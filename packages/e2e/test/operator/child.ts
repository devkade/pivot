// The process the operator-server SIGKILL test kills: the real host assembly on SQLite with no extension at all and the operator
// socket on, driven by a client over that socket. A kill is process.kill(SIGKILL) at an exact program point (a core failpoint
// or a model call), never at a time. The recover phase resends the same clientMessageId.
//
//   node child.ts --dir <dir> --phase run|recover --scenario operator [--tag <label>]
//   env PIVOT_KILL_AT=<failpoint>#<hit> | exec.call:<n> | quiescent
//
// Exit codes: 0 reached quiescence and closed gracefully; 3 reached quiescence but the armed kill point was never hit; 1 error.
import { existsSync, lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { entryId } from "@pivot/extension-api";
import { connectOperator, startPivotHost, type PivotProbe, type PivotTestHooks } from "@pivot/host";
import { call, fauxModels, parseTrigger, say, scripted } from "../kit.ts";
import { appendEvent, resultPath, type EventInput } from "../recovery/events.ts";
import { ASK, CLIENT_MESSAGE_ID, INSTANCE, RESULT_TEXT, SOURCE_EXTENSION, socketPath } from "./shared.ts";

const { values } = parseArgs({ options: { dir: { type: "string" }, phase: { type: "string" }, scenario: { type: "string" }, tag: { type: "string" } } });
const dir = values.dir ?? fail("--dir is required");
const phase = values.phase === "run" || values.phase === "recover" ? values.phase : fail("--phase must be run or recover");
const tag = values.tag ?? phase;

function fail(message: string): never {
  console.error(`child: ${message}`);
  process.exit(1);
}

type KillSpec =
  | { readonly kind: "failpoint"; readonly name: string; readonly hit: number }
  | { readonly kind: "exec"; readonly n: number }
  | { readonly kind: "quiescent" };

function parseKill(text: string | undefined): KillSpec | undefined {
  if (!text) return undefined;
  if (text === "quiescent") return { kind: "quiescent" };
  const exec = /^exec\.call:(\d+)$/.exec(text);
  if (exec) return { kind: "exec", n: Number(exec[1]) };
  const failpoint = /^([a-z.-]+)#(\d+)$/.exec(text);
  if (failpoint) return { kind: "failpoint", name: failpoint[1]!, hit: Number(failpoint[2]) };
  return fail(`bad PIVOT_KILL_AT ${text}`);
}
const killText = process.env.PIVOT_KILL_AT || undefined;
const kill = parseKill(killText);

const record = (event: EventInput): void => appendEvent(dir, tag, event);
record({ t: "process-start", phase, killAt: killText ?? null });

function killSelf(at: string): Promise<never> {
  record({ t: "kill", at });
  process.kill(process.pid, "SIGKILL");
  return new Promise<never>(() => {});
}

let version = 0;
let wake: (() => void) | undefined;
const poke = (): void => {
  version += 1;
  wake?.();
};

async function until(check: () => Promise<boolean>, what: string, ms = 90_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const seen = version;
    if (await check()) return;
    if (version !== seen) continue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve, reject) => {
      wake = resolve;
      timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), Math.max(1, deadline - Date.now()));
    }).finally(() => clearTimeout(timer));
    wake = undefined;
  }
}

const main = scripted((messages) => {
  const last = messages.at(-1)!;
  poke();
  if (last.role === "toolResult") return say("started");
  const trigger = parseTrigger(last.text);
  if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
  const report = /^\[report ticket (\S+)\] state: \w+; answer in plain text in this conversation\n([^\n]*)/.exec(last.text);
  if (report) return say(`The result: ${report[2]}`);
  return say("ok");
});

let execCalls = 0;
const exec = scripted(async (messages) => {
  const last = messages.at(-1)!;
  execCalls += 1;
  record({ t: "exec.call", n: execCalls, users: messages.filter((m) => m.role === "user").length, results: messages.filter((m) => m.role === "toolResult").length });
  if (kill?.kind === "exec" && kill.n === execCalls) await killSelf(`exec.call:${execCalls}`);
  poke();
  return last.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: RESULT_TEXT, evidence: "cat hello.txt printed hi" });
});

let probe: PivotProbe | undefined;
const testHooks: PivotTestHooks = {
  async failpoint(name, hit) {
    record({ t: "failpoint", name, hit });
    poke();
    if (kill?.kind === "failpoint" && kill.name === name && kill.hit === hit) await killSelf(`${name}#${hit}`);
  },
  onOpen(p) {
    probe = p;
  },
};
const theProbe = (): PivotProbe => probe ?? fail("no probe: onOpen did not run");

const socket = socketPath(dir);
const workRoot = join(dir, "work");
const stale = existsSync(socket) && lstatSync(socket).isSocket();
record({ t: "operator.socket", stale });

const host = await startPivotHost({
  ...fauxModels(main, exec).config,
  openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
  extensions: [],
  messengers: [],
  builtinExecutor: { workRoot, agentHome: join(dir, "home") },
  operator: { socketPath: socket, instance: INSTANCE },
  testHooks,
  loop: { onFailure: (error, attempt) => console.error(`child: session failed on attempt ${attempt}`, error instanceof Error ? error.message : error) },
});

const core = () => {
  const running = host.current();
  if (!running) throw new Error("Pivot is not open");
  return running.core;
};
const client = await connectOperator(socket);

record({ t: "ready" });
console.log("ready");

interface Entry {
  readonly kind: string;
  readonly text: string;
}

async function history(): Promise<Entry[]> {
  const all: Entry[] = [];
  let before: string | undefined;
  do {
    const page = await client.call<{ items: Entry[]; next?: string }>("chat", "history", { conversation: "main", limit: 50, ...(before === undefined ? {} : { before }) });
    all.push(...page.items);
    before = page.next;
  } while (before !== undefined);
  return all;
}

async function ticketId(): Promise<string | undefined> {
  const disposition = await core().read({ kind: "disposition", source: { entry: entryId(SOURCE_EXTENSION) }, triggerId: CLIENT_MESSAGE_ID });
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
  if ((await core().read({ kind: "ticket", ticketId: id }))?.stage !== "completed") return false;
  if (!(await theProbe().sealed(id))) return false;
  await theProbe().mainIdle();
  return (await mainTexts()).results.length > 0;
}

let said: string | undefined;

async function collect() {
  const id = (await ticketId()) ?? fail("no Ticket was started");
  const view = await core().read({ kind: "ticket", ticketId: id });
  const entries = await history();
  const tickets = await client.call<{ total: number }>("tickets", "list", {});
  return {
    ticketId: id,
    stage: view?.stage ?? null,
    outcomeText: view?.outcome?.text ?? null,
    pendingReceipts: await theProbe().pendingReceipts(),
    ackReceipt: (await core().read({ kind: "receipt", messageId: `ack:${id}` }))?.status ?? null,
    sealed: await theProbe().sealed(id),
    workDirExists: existsSync(join(workRoot, id)),
    main: await mainTexts(),
    operator: {
      said: said ?? null,
      ticketsTotal: tickets.total,
      historyTriggers: entries.filter((entry) => entry.kind === "trigger" && entry.text === ASK).length,
      historyAnswers: entries.filter((entry) => entry.kind === "assistant" && entry.text.startsWith("The result:")).map((entry) => entry.text),
    },
  };
}

async function finish(code: number): Promise<never> {
  writeFileSync(resultPath(dir), JSON.stringify(await collect()));
  await client.close();
  await host.close();
  await host.done;
  return process.exit(code);
}

try {
  said = (await client.call<{ result: string }>("chat", "say", { text: ASK, clientMessageId: CLIENT_MESSAGE_ID })).result;
  record({ t: "operator.said", result: said });
  await until(done, "the Ticket to complete and Main to answer");
  record({ t: "quiescent" });
  console.log("quiescent");
  if (kill?.kind === "quiescent") await killSelf("quiescent");
  await finish(kill !== undefined ? 3 : 0);
} catch (error) {
  console.error("child: failed:", error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
}
