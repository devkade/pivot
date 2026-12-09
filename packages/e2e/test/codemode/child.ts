// The process the codemode SIGKILL test kills: the real host assembly on SQLite with no extension, the built-in Executor
// with codemode on, and one Ticket whose Executor runs a script. The kill is the script's own second nested call, which
// names this process's pid, so the process dies mid-script, after two of the three tool calls.
//
//   node child.ts --dir <dir> --phase run|recover --scenario codemode [--tag <label>]
//
// Exit codes: 0 reached quiescence and closed gracefully; 1 error; killed by SIGKILL at the script's second call.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { startPivotHost, type PivotProbe, type PivotTestHooks } from "@pivot/host";
import { threadKey } from "@pivot/extension-api";
import { call, fauxModels, parseTrigger, say, scripted } from "../kit.ts";
import { bashEntry, codingToolEntry } from "../bash-tool.ts";
import { appendEvent, resultPath, type EventInput } from "../recovery/events.ts";
import { RESULT_TEXT, script, SOURCE, TRIGGER_ID } from "./shared.ts";
import { changeSignal, waitUntil } from "@pivot/extension-api/testing";

const { values } = parseArgs({ options: { dir: { type: "string" }, phase: { type: "string" }, scenario: { type: "string" }, tag: { type: "string" } } });
const dir = values.dir ?? fail("--dir is required");
const phase = values.phase === "run" || values.phase === "recover" ? values.phase : fail("--phase must be run or recover");
const tag = values.tag ?? phase;

function fail(message: string): never {
  console.error(`child: ${message}`);
  process.exit(1);
}

const record = (event: EventInput): void => appendEvent(dir, tag, event);
record({ t: "process-start", phase, killAt: null });

// Each place the world changes pokes; a wait re-checks only then, or fails at its deadline.
const changes = changeSignal();
const poke = changes.poke;

const until = (check: () => Promise<boolean>, what: string): Promise<void> =>
  waitUntil(check, what, { ms: 120_000, pollMs: Number.POSITIVE_INFINITY, wake: changes.wake });

const main = scripted((messages) => {
  const last = messages.at(-1)!;
  poke();
  if (last.role === "toolResult") return say("started");
  const trigger = parseTrigger(last.text);
  if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "run the script" });
  const report = /^\[report ticket (\S+)\] state: \w+; answer in plain text in this conversation\n([^\n]*)/.exec(last.text);
  if (report) return say(`The result: ${report[2]}`);
  return say("ok");
});

// The same three nested calls, one model turn per call: the `codemode-off` run measures what the codemode run costs.
const DIRECT = ["echo 1 >> calls.txt", "echo 2 >> calls.txt", "echo 3 >> calls.txt"];
const off = values.scenario === "codemode-off";

let execCalls = 0;
let reported = false;
const exec = scripted(async (messages) => {
  const last = messages.at(-1)!;
  execCalls += 1;
  const toolResults = messages.filter((m) => m.role === "toolResult");
  record({ t: "exec.call", n: execCalls, users: messages.filter((m) => m.role === "user").length, results: toolResults.length });
  poke();
  // One Report ends the run; after it the model only speaks, so the fake never reports twice.
  if (reported) return say("finished");
  if (off) {
    if (toolResults.length < DIRECT.length) return call("bash", { command: DIRECT[toolResults.length]! });
    reported = true;
    return call("report", { state: "ready", text: RESULT_TEXT, evidence: last.text.slice(0, 200) });
  }
  // One script, then the report: the script is where the kill happens.
  // The kill names this process, so it lands on the host and not on the job's collector under it.
  if (toolResults.length === 0) return call("codemode", { code: script(process.pid) });
  reported = true;
  // After Recovery the script comes back as an error that names what ran: report that, not a claim of success.
  const interrupted = last.text.includes("may have partially run");
  return call("report", {
    state: "ready",
    text: interrupted ? "the script was interrupted" : RESULT_TEXT,
    evidence: last.text.slice(0, 600),
  });
});

let probe: PivotProbe | undefined;
const testHooks: PivotTestHooks = {
  async failpoint(name, hit) {
    record({ t: "failpoint", name, hit });
    poke();
  },
  onOpen(p) {
    probe = p;
  },
};
const theProbe = (): PivotProbe => probe ?? fail("no probe: onOpen did not run");

const workRoot = join(dir, "work");
const bash = bashEntry(join(dir, "home"));
// codemode and read are entries of @pivot/coding-tools now; the off scenario runs without the codemode entry.
const codemodeEntry = off ? undefined : codingToolEntry("codemode", join(dir, "home"));
const readEntry = codingToolEntry("read", join(dir, "home"));
const storagePath = join(dir, "pivot.sqlite");
const host = await startPivotHost({
  ...fauxModels(main, exec).config,
  openStorage: () => openNodeSqliteStorage(storagePath),
  extensions: [bash.facet, readEntry.facet, ...(codemodeEntry === undefined ? [] : [codemodeEntry.facet])],
  messengers: [],
  builtinExecutor: {
    workRoot,
    agentHome: join(dir, "home"),
    agentExtensions: [...bash.agentExtensions, readEntry.name, ...(codemodeEntry === undefined ? [] : [codemodeEntry.name])],
  },
  testHooks,
  loop: { onFailure: (error, attempt) => console.error(`child: session failed on attempt ${attempt}`, error instanceof Error ? error.message : error) },
});

const core = () => {
  const running = host.current();
  if (!running) throw new Error("Pivot is not open");
  return running.core;
};

record({ t: "ready" });
console.log("ready");

async function ticketId(): Promise<string | undefined> {
  const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: TRIGGER_ID });
  return disposition?.kind === "main-session" ? disposition.started[0] : undefined;
}

async function mainTexts() {
  const messages = await theProbe().mainMessages();
  return {
    triggers: messages.filter((m) => m.role === "user" && m.text.startsWith("[trigger ")).length,
    created: messages.filter((m) => m.role === "user" && m.text.startsWith("[ticket ")).length,
    reports: messages.filter((m) => m.role === "user" && m.text.startsWith("[report ticket ")).length,
    results: messages.filter((m) => m.role === "assistant" && m.text.includes("The result:")).map((m) => m.text),
  };
}

async function done(): Promise<boolean> {
  const id = await ticketId();
  if (id === undefined) return false;
  const view = await core().read({ kind: "ticket", ticketId: id });
  if (view?.stage !== "completed") return false;
  // A judgement the ready Report asked for runs beside the period; the recover phase is quiet only after it settles.
  if (Object.values(view.planJudgements ?? {}).some((judgement) => judgement.status === "requested" || judgement.status === "running")) return false;
  if (!(await theProbe().sealed(id))) return false;
  await theProbe().mainIdle();
  return (await mainTexts()).results.length > 0;
}

// The rows codemode added: its own documents (run, journal, store) and the nested calls' documents, by kind.
function codemodeStorage(): {
  readonly kinds: Record<string, { readonly rows: number; readonly bytes: number }>;
  readonly documents: { readonly rows: number; readonly bytes: number };
  readonly revisions: { readonly rows: number; readonly bytes: number };
  readonly databaseBytes: number;
} {
  const db = new DatabaseSync(storagePath, { readOnly: true });
  try {
    const rows = db.prepare("select kind, count(*) as n, sum(length(record)) as bytes from documents group by kind order by kind").all() as {
      kind: string;
      n: number;
      bytes: number;
    }[];
    const kinds: Record<string, { rows: number; bytes: number }> = {};
    for (const row of rows) if (row.kind.includes("codemode")) kinds[row.kind] = { rows: Number(row.n), bytes: Number(row.bytes ?? 0) };
    const all = db.prepare("select count(*) as rows, sum(length(record)) as bytes from documents").get() as { rows: number; bytes: number };
    const revisions = db.prepare("select count(*) as rows, sum(length(content)) as bytes from document_revisions").get() as { rows: number; bytes: number };
    const pages = db.prepare("pragma page_count").get() as { page_count: number };
    return {
      kinds,
      documents: { rows: Number(all.rows), bytes: Number(all.bytes ?? 0) },
      revisions: { rows: Number(revisions.rows), bytes: Number(revisions.bytes ?? 0) },
      databaseBytes: Number(pages.page_count) * 4096,
    };
  } finally {
    db.close();
  }
}

async function collect() {
  const id = (await ticketId()) ?? fail("no Ticket was started");
  const view = await core().read({ kind: "ticket", ticketId: id });
  const callsPath = join(workRoot, id, "calls.txt");
  return {
    ticketId: id,
    stage: view?.stage ?? null,
    outcomeText: view?.outcome?.text ?? null,
    evidence: view?.outcome?.evidence ?? "",
    pendingReceipts: await theProbe().pendingReceipts(),
    sealed: await theProbe().sealed(id),
    calls: existsSync(callsPath) ? readFileSync(callsPath, "utf8").trim().split("\n") : [],
    main: await mainTexts(),
    storage: codemodeStorage(),
  };
}

async function finish(code: number): Promise<never> {
  writeFileSync(resultPath(dir), JSON.stringify(await collect()));
  await host.close();
  await host.done;
  return process.exit(code);
}

try {
  if (phase === "run") {
    await core().receive({
      source: SOURCE,
      triggerId: TRIGGER_ID,
      threadKeys: [threadKey("console:chat-1")],
      author: { id: "person" },
      text: "run the script",
      addressed: true,
      receivedAt: 1_000,
      raw: {},
    });
  }
  await until(done, "the Ticket to complete and Main to answer");
  record({ t: "quiescent" });
  console.log("quiescent");
  await finish(0);
} catch (error) {
  console.error("child: failed:", error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
}
