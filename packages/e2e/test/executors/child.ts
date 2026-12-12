// The process the Executors SIGKILL test kills: the real host assembly on SQLite with two Executors, the core's built-in one
// (the default) and a fake external one (an entry that gives no agent profile, so the core makes it no conversation). The
// Ticket is created on the external one. The child drives start, deliver and stop on it, then Recovery has to reach that same
// Executor and never the default. A kill is process.kill(SIGKILL) at an exact program point (a core failpoint, or a call into
// the external Executor), never at a time.
//
//   node child.ts --dir <dir> --phase run|recover --scenario executors [--tag <label>]
//   env PIVOT_KILL_AT=<failpoint>#<hit> | ext.start#<n> | ext.deliver#<n> | ext.stop#<n>
//
// Exit codes: 0 reached quiescence and closed gracefully; 3 reached quiescence but the armed kill point was never hit; 1 error.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { startPivotHost, type PivotProbe, type PivotTestHooks } from "@pivot/host";
import { threadKey, type ExecutorExtension, type Trigger } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { call, fauxModels, parseTrigger, say, scripted } from "../kit.ts";
import { appendEvent, resultPath, type EventInput } from "../recovery/events.ts";
import { EXTERNAL_ID, EXTERNAL_EXTENSION, FIRST_TRIGGER, PROGRESS_TEXT, SECOND_TRIGGER, SOURCE } from "./shared.ts";
import { changeSignal, waitForValue } from "@pivot/extension-api/testing";

const { values } = parseArgs({ options: { dir: { type: "string" }, phase: { type: "string" }, scenario: { type: "string" }, tag: { type: "string" } } });
const dir = values.dir ?? fail("--dir is required");
const phase = values.phase === "run" || values.phase === "recover" ? values.phase : fail("--phase must be run or recover");
const tag = values.tag ?? phase;

function fail(message: string): never {
  console.error(`child: ${message}`);
  process.exit(1);
}

type KillSpec = { readonly kind: "failpoint"; readonly name: string; readonly hit: number };

function parseKill(text: string | undefined): KillSpec | undefined {
  if (!text) return undefined;
  const point = /^([a-z.-]+)#(\d+)$/.exec(text);
  if (point) return { kind: "failpoint", name: point[1]!, hit: Number(point[2]) };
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

// Each place the world changes pokes; a wait re-checks only then, or fails at its deadline.
const changes = changeSignal();
const poke = changes.poke;

function until<T>(check: () => Promise<T | false | undefined>, what: string): Promise<T> {
  return waitForValue(async () => {
    const found = await check();
    return found === false ? undefined : found;
  }, what, { ms: 90_000, pollMs: Number.POSITIVE_INFINITY, wake: changes.wake });
}

// What the external Executor remembers across kills: it stands for an agent that runs outside Pivot, so its memory is a file.
type External =
  | { readonly t: "start"; readonly ticketId: string; readonly number: number }
  | { readonly t: "deliver"; readonly ticketId: string; readonly key: string }
  | { readonly t: "stop"; readonly ticketId: string }
  | { readonly t: "reported"; readonly ticketId: string; readonly number: number };
const externalPath = join(dir, "external.jsonl");
const remember = (event: External): void => {
  appendFileSync(externalPath, `${JSON.stringify({ pid: process.pid, ...event })}\n`);
  poke();
};
const remembered = (): External[] =>
  existsSync(externalPath)
    ? readFileSync(externalPath, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as External)
    : [];

const main = scripted((messages) => {
  const last = messages.at(-1)!;
  poke();
  if (last.role === "toolResult") return say("started");
  const trigger = parseTrigger(last.text);
  if (trigger && last.text.includes("on ext")) {
    return call("create_ticket", { triggerRef: trigger.ref, brief: "do the work on the external agent", executor: EXTERNAL_ID });
  }
  if (last.text.startsWith("[report ticket ")) return say("noted");
  return say("ok");
});

let defaultCalls = 0;
const exec = scripted(async () => {
  defaultCalls += 1;
  record({ t: "exec.call", n: defaultCalls, users: 0, results: 0 });
  poke();
  return say("the default Executor must never run this Ticket");
});

const pointHits = { start: 0, deliver: 0, stop: 0 };
async function atExternal(point: keyof typeof pointHits): Promise<void> {
  const name = `ext.${point}`;
  const hit = (pointHits[point] += 1);
  record({ t: "failpoint", name, hit });
  poke();
  if (kill?.kind === "failpoint" && kill.name === name && kill.hit === hit) await killSelf(`${name}#${hit}`);
}

const external: ExecutorExtension = {
  kind: "executor",
  name: EXTERNAL_EXTENSION,
  description: "An agent that runs outside Pivot and reports itself.",
  async start(assignment, context) {
    remember({ t: "start", ticketId: assignment.ticketId, number: assignment.number });
    await atExternal("start");
    const done = remembered().some((e) => e.t === "reported" && e.ticketId === assignment.ticketId && e.number === assignment.number);
    if (done) return;
    await context.core.report({ ticketId: assignment.ticketId, state: "progress", text: PROGRESS_TEXT });
    remember({ t: "reported", ticketId: assignment.ticketId, number: assignment.number });
  },
  async deliver(ticketId, _input, _context, delivery) {
    remember({ t: "deliver", ticketId, key: delivery.key });
    await atExternal("deliver");
  },
  async stop(ticketId) {
    remember({ t: "stop", ticketId });
    await atExternal("stop");
  },
};

let probe: PivotProbe | undefined;
// Every remaining kill point names an ext.* point, handled by atExternal; a core failpoint here is recorded but never killed.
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
const host = await startPivotHost({
  ...fauxModels(main, exec).config,
  openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
  extensions: [{ name: "test-external", facet: definePivotExtensionFacet(external, { entryId: external.name }) }],
  executors: { [EXTERNAL_ID]: { extension: EXTERNAL_EXTENSION } },
  messengers: [],
  builtinExecutor: { workRoot, agentHome: join(dir, "home") },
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

const trigger = (triggerId: string, text: string): Trigger => ({
  source: SOURCE,
  triggerId,
  threadKeys: [threadKey("console:chat-1")],
  author: { id: "person" },
  text,
  addressed: true,
  receivedAt: 1_000,
  raw: {},
});

async function ticketId(): Promise<string | undefined> {
  const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: FIRST_TRIGGER });
  return disposition?.kind === "main-session" ? disposition.started[0] : undefined;
}

async function mainTexts() {
  const messages = await theProbe().mainMessages();
  const triggerCards = messages.filter((m) => m.role === "user" && m.text.startsWith("[trigger "));
  return {
    triggers: triggerCards.length,
    // In order, so F3's stop release (a second card for the same ref, not a new Trigger) is distinguishable from a fresh one.
    triggerRefs: triggerCards.map((m) => parseTrigger(m.text)?.ref ?? m.text),
    created: messages.filter((m) => m.role === "user" && m.text.startsWith("[ticket ")).length,
    reports: messages.filter((m) => m.role === "user" && m.text.startsWith("[report ticket ")).length,
  };
}

// A progress Report that changes no question and has no channel to answer in wakes no Main run, so it is read where it
// stays: the entries a reload of Main's conversation reads.
async function historyReports(id: string): Promise<number> {
  const entries = await core().entries({ conversation: "main" });
  return entries.items.filter((entry) => entry.report?.ticketId === id).length;
}

// Every step is repeatable, so the recover phase runs the same script over whatever the kill left behind.
async function drive(): Promise<void> {
  await core().receive(trigger(FIRST_TRIGGER, "please do the work on ext"));
  const id = await until(ticketId, "Main to create the Ticket");
  await until(async () => remembered().some((e) => e.t === "reported" && e.ticketId === id), "the external Executor to report");
  await core().receive(trigger(SECOND_TRIGGER, "one more thing for the same work"));
  try {
    await core().deliver({ ticketId: id, source: SOURCE, triggerId: SECOND_TRIGGER });
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ticket_stopped") throw error;
  }
  await until(async () => remembered().some((e) => e.t === "deliver" && e.ticketId === id), "the delivery to reach the external Executor");
  await core().stop({ ticketId: id });
}

async function done(): Promise<boolean> {
  const id = await ticketId();
  if (id === undefined) return false;
  if ((await core().read({ kind: "ticket", ticketId: id }))?.stage !== "stopped") return false;
  await theProbe().mainIdle();
  return (await historyReports(id)) >= 1;
}

async function collect() {
  const id = (await ticketId()) ?? fail("no Ticket was started");
  const view = await core().read({ kind: "ticket", ticketId: id });
  const events = remembered();
  const ofTicket = <T extends External>(t: T["t"]) => events.filter((e): e is T => e.t === t);
  return {
    ticketId: id,
    stage: view?.stage ?? null,
    pendingReceipts: await theProbe().pendingReceipts(),
    // The core's held opening line (`open:<ticketId>`) is written only when a Channel could send it.
    ackReceipt: (await core().read({ kind: "receipt", messageId: `open:${id}` }))?.status ?? null,
    workDirExists: existsSync(join(workRoot, id)),
    main: { ...(await mainTexts()), historyReports: await historyReports(id) },
    external: {
      tickets: [...new Set(events.map((e) => e.ticketId))],
      started: [...new Set(ofTicket<Extract<External, { t: "start" }>>("start").map((e) => e.number))],
      delivered: [...new Set(ofTicket<Extract<External, { t: "deliver" }>>("deliver").map((e) => e.key))],
      stopped: ofTicket("stop").length > 0,
      reported: [...new Set(ofTicket<Extract<External, { t: "reported" }>>("reported").map((e) => e.number))],
    },
  };
}

async function finish(code: number): Promise<never> {
  writeFileSync(resultPath(dir), JSON.stringify(await collect()));
  await host.close();
  await host.done;
  return process.exit(code);
}

try {
  await drive();
  await until(done, "the Ticket to be stopped and Main to have heard the report");
  record({ t: "quiescent" });
  console.log("quiescent");
  await finish(kill !== undefined ? 3 : 0);
} catch (error) {
  console.error("child: failed:", error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
}
