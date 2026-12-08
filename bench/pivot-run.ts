#!/usr/bin/env node
// One scripted Pivot session on the real host assembly (packages/host/src/main.ts minus the server, the messengers and
// the supervisor), with no model double: Main and the Executors call the proxy the settings file names.
//
//   node bench/pivot-run.ts --script session.json --config config.json --home <PIVOT_HOME> --out <dir>
//        [--turn-limit 60] [--wall-ms 2700000]
//
// Writes into --out: events.jsonl (every Pivot event and every send, as they happen), prompts.txt (the prompt layers
// Main and the Executors start with), result.json (per message and per item, plus tokens), and copies of pivot.sqlite
// and telemetry.sqlite after the host closed them. The item directories are the session's own, unchanged: each Ticket's
// work directory is a symlink to its item's, and `bench/runner/bash-entry.ts` sends that item's bash through the bridge.
import { copyFile, lstat, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { parseArgs, promisify } from "node:util";
import { execFile } from "node:child_process";
import type { Models } from "@earendil-works/pi-ai";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { PivotEvent } from "@pivot/core";
import { defineAgentFacet, definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeMessenger } from "@pivot/extension-api/testing";
// A type-only import: it is erased, so it loads nothing before PIVOT_HOME is set below.
import type { PivotHost } from "../packages/host/src/assemble.ts";
import { runSession, SESSION_SOURCE, ticketIdsFor, type SessionResult, type SessionScript, type TurnCounter } from "./runner/session.ts";
import { usageFromPivotDatabase, type UsageSplit } from "./runner/usage.ts";
import { archiveWorkspace, reviewSnapshotExtension } from "./runner/review-snapshots.ts";
import { ConfigError } from "../packages/host/src/config-error.ts";

const USAGE = `usage: node bench/pivot-run.ts --script <session.json> --config <config.json> --home <dir> --out <dir>
       [--turn-limit <turns>] [--wall-ms <ms>] [--review-round-snapshots]`;

function fail(message: string): never {
  console.error(`pivot-run: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

const { values } = parseArgs({
  options: {
    script: { type: "string" },
    config: { type: "string" },
    home: { type: "string" },
    out: { type: "string" },
    "turn-limit": { type: "string" },
    "wall-ms": { type: "string" },
    // Overrides the settings file's thinking level for this run (the level is part of what a run measures).
    thinking: { type: "string" },
    // Without a channel the core tells Main to answer "in plain text in this conversation", which a deployment with a
    // messenger never sees; the default is a fake messenger on the session's source, so Main reads production's cards.
    "no-channel": { type: "boolean" },
    "review-round-snapshots": { type: "boolean" },
  },
  strict: true,
});
if (values.script === undefined) fail("--script is required");
if (values.config === undefined) fail("--config is required");
if (values.home === undefined) fail("--home is required");
if (values.out === undefined) fail("--out is required");

const scriptPath = resolve(values.script);
const outDir = resolve(values.out);

// A verifier reads an item's own directory and /logs/verifier; the runner must never write inside an item.
const script = JSON.parse(await readFile(scriptPath, "utf8")) as SessionScript;
for (const item of script.items) {
  const workDir = resolve(item.workDir);
  if (outDir === workDir || outDir.startsWith(workDir + sep)) fail(`--out ${outDir} is inside item "${item.id}" (${workDir})`);
}

// The session's backstops: a flag, else what the bundle wrote from its items' budgets, else the defaults. Each item's
// own limit is its budget (`budgetMs`), enforced by the runner from the moment its Ticket opens. A bundle's turnLimit
// null (a no-budget batch) means no turn limit; the wall clock still holds.
const turnLimit =
  values["turn-limit"] !== undefined ? Number(values["turn-limit"]) : script.limits?.turnLimit === null ? Number.POSITIVE_INFINITY : (script.limits?.turnLimit ?? 60);
if (Number.isNaN(turnLimit) || turnLimit <= 0 || (values["turn-limit"] !== undefined && !Number.isFinite(turnLimit))) fail("--turn-limit must be a positive number");
const wallClockMs = values["wall-ms"] !== undefined ? Number(values["wall-ms"]) : (script.limits?.wallMs ?? 45 * 60_000);
if (!Number.isFinite(wallClockMs) || wallClockMs <= 0) fail("--wall-ms must be a positive number");

// paths.ts computes its constants at import, so PIVOT_HOME has to be set before any host module is loaded, and the
// instance is the one --home names whatever the caller's environment already holds.
process.env.PIVOT_HOME = resolve(values.home);
const startedAt = new Date().toISOString();
await mkdir(outDir, { recursive: true });

// The host assembly, by path rather than by package name: every module here computes its paths at import, and one
// Pivot (not two copies reached through two resolutions) has to be what this run opens.
const host = await import("../packages/host/src/assemble.ts");
const configModule = await import("../packages/host/src/config.ts");
const modelsModule = await import("../packages/host/src/models.ts");
const composeModule = await import("../packages/host/src/compose.ts");
const paths = await import("../packages/host/src/paths.ts");
const agentEntries = await import("../packages/host/src/agent-entries.ts");
const promptLayers = await import("../packages/host/src/prompts.ts");
const homeLayout = await import("../packages/host/src/home-layout.ts");
const sqliteStorage = await import("../packages/host/src/storage.ts");
const telemetryModule = await import("../packages/host/src/telemetry.ts");
const skillsModule = await import("../extensions/agent-skills/src/skills.ts");
const { createNodePhotonImages } = await import("@earendil-works/pi-durable/images/node");

const CONFIG_EXIT_CODE = 78;

// A settings failure exits 78, as `main.ts` does, so a run that never started is distinguishable from a failed session.
function dieOnConfigError(error: unknown): never {
  if (error instanceof ConfigError) {
    console.error(`pivot-run: ${error.message}`);
    process.exit(CONFIG_EXIT_CODE);
  }
  throw error;
}

const configPath = resolve(values.config);
const config = await configModule.loadPivotConfig({ path: configPath }).catch(dieOnConfigError);
await mkdir(paths.BOT_DIR, { recursive: true, mode: 0o700 });
await mkdir(paths.STATE_DIR, { recursive: true, mode: 0o700 });
await homeLayout.assertLayoutCurrent(paths.BOT_DIR).catch(dieOnConfigError);

const built = await modelsModule.buildModels(config, await modelsModule.openPiModels()).catch(dieOnConfigError);
const counted = turnCounter();
const models = countedModels(built.models, counted);
let images: ImageProcessor | undefined;
try {
  if (config.builtin?.images !== false) images = await createNodePhotonImages();
} catch (error) {
  console.error(`pivot-run: the image processor could not start (${error instanceof Error ? error.name : "error"}); read passes images through unchanged`);
}
const composed = composeModule.composeFromConfig({ config, agentDir: paths.AGENT_DIR, ...(images === undefined ? {} : { images }) });
const bundles = agentEntries.agentBundles(composed.agents);
const prompts = await promptLayers.loadPromptsFromConfig(config, { botDir: paths.BOT_DIR, agentDir: paths.AGENT_DIR });
const telemetry = await telemetryModule.openTelemetry();

// The prompt layers, before anything opens a model: same text `pnpm run prompts -w @pivot/host` prints.
{
  const lines = ["== files ==", ...(prompts.files.length === 0 ? ["(none)"] : prompts.files.map((file) => `${file.path}: ${file.chars} chars`)), "\n== main ==\n", prompts.main, "\n== executor ==\n", prompts.executor];
  const skillsEntry = config.entries.find((entry) => entry.entryId === "skills");
  const loaded = await skillsModule.loadSkills({ agentSkillsDir: paths.SKILLS_DIR, ...(skillsEntry === undefined ? {} : { config: skillsEntry.settings as never }) });
  lines.push("\n== executor skills ==\n", ...skillsModule.describeSkills(loaded));
  await writeFile(join(outDir, "prompts.txt"), `${lines.join("\n")}\n`);
}

// Events reach the session through a bus of its own: the host has one `onEvent` for its whole life, and the session
// subscribes before the core opens.
const listeners = new Set<(event: PivotEvent) => void>();
const bus = {
  subscribe(listener: (event: PivotEvent) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
const emit = (event: PivotEvent): void => {
  for (const listener of [...listeners]) listener(event);
};

// The fake messenger is registered under the session's own source entry, so the Triggers the runner hands the core
// come from a source with a channel: Main's cards say "reply in thread", and what it sends is recorded in `sent`.
const channel = values["no-channel"] ? undefined : createFakeMessenger({ name: SESSION_SOURCE.entry });
const captureWork = values["review-round-snapshots"] ? script.items[0]?.workDir : undefined;
if (values["review-round-snapshots"] && (script.items.length !== 1 || captureWork === undefined)) fail("snapshot capture requires one item");
const captureDir = join(outDir, "review-rounds");
const snapshotExtension = captureWork === undefined ? undefined : reviewSnapshotExtension(await realpath(captureWork), captureDir);
const extensions = channel === undefined ? composed.extensions : [...composed.extensions, { name: "@pivot-bench/channel", facet: definePivotExtensionFacet(channel, { entryId: channel.name }) }];
const executorExtensions = snapshotExtension === undefined ? bundles.executor : [...bundles.executor, snapshotExtension.name];

const prepared = await host.preparePivotHost({
  openStorage: () => sqliteStorage.openSqliteStorage(paths.STORAGE_PATH),
  models,
  mainModel: built.mainModel,
  executorModel: built.executorModel,
  thinkingLevel: (values.thinking ?? built.thinkingLevel) as typeof built.thinkingLevel,
  telemetry: telemetry.context,
  extensions: snapshotExtension === undefined ? extensions : [...extensions, { name: "@pivot-bench/review-snapshots", facet: defineAgentFacet(snapshotExtension) }],
  ...(composed.executors === undefined ? {} : { executors: composed.executors }),
  ...(composed.defaultExecutor === undefined ? {} : { defaultExecutor: composed.defaultExecutor }),
  builtinExecutor: {
    ...composed.builtinExecutor,
    ...(executorExtensions.length === 0 ? {} : { agentExtensions: executorExtensions }),
    ...(bundles.executorNotes.length === 0 ? {} : { assignmentNotes: bundles.executorNotes }),
  },
  messengers: channel === undefined ? composed.messengers : [...composed.messengers, channel.name],
  ...(bundles.main.length === 0 ? {} : { mainExtensions: bundles.main }),
  ...(prompts.main ? { mainPromptSuffix: prompts.main } : {}),
  ...(prompts.executor ? { executorPromptSuffix: prompts.executor } : {}),
  migrateIdentity: composed.identity,
  timeZone: config.timeZone,
  onEvent: emit,
  ...(config.main.codemode ? { mainCodemode: true, mainCodemodeInlineBudget: config.main.codemodeInlineBudget ?? 0 } : {}),
  ...(config.runtime.restartLimit === undefined ? {} : { restartLimit: config.runtime.restartLimit }),
  ...(config.runtime.compaction === undefined ? {} : { compaction: config.runtime.compaction }),
}).catch(async (error: unknown) => {
  // Nothing opened a database: only the telemetry file did, and it stays consistent when it is closed here.
  await telemetry.close();
  throw error;
});

let pivotHost: PivotHost | undefined;
let session: SessionResult | undefined;
const workRoot = join(paths.AGENT_DIR, "tickets");
try {
  pivotHost = await prepared.go();
  const running = pivotHost.current();
  if (running === undefined) throw new Error("Pivot did not open");

  session = await runSession({
    pivot: {
      receive: (trigger) => running.core.receive(trigger),
      read: (query) => running.core.read(query),
      entries: (query) => running.core.entries(query),
      watchEntries: (input, listener) => running.core.watchEntries(input, listener),
      events: bus,
      stop: (input) => running.core.stop({ ticketId: input.ticketId }),
    },
    script,
    turns: counted,
    eventsPath: join(outDir, "events.jsonl"),
    turnLimit,
    wallClockMs,
    answersThroughChannel: channel !== undefined,
    beforeSend: async (message) => {
      if (message.item === undefined) return;
      const item = script.items.find((candidate) => candidate.id === message.item);
      if (item === undefined) throw new Error(`message "${message.id}" names no item "${message.item}"`);
      await mkdir(item.workDir, { recursive: true });
      // The core works each Ticket in <workRoot>/<ticketId>; linking it to the item's directory before the message is
      // received is what makes the Executor's cwd the item's files. Every message about an item gets its links, not
      // only a job: Main may open a new Ticket for a follow-up or a change, and that Ticket works on the same files.
      for (const ticketId of ticketIdsFor(message.id)) await linkTicket(workRoot, ticketId, item.workDir);
      await mirrorInItem(item.id, workRoot, ticketIdsFor(message.id), item.workDir);
    },
  });
} finally {
  try {
    await pivotHost?.close();
  } finally {
    await telemetry.close();
  }
}

if (captureWork !== undefined) {
  await archiveWorkspace(captureWork, join(captureDir, "terminal.tar")).catch((error: unknown) => {
    console.error(`terminal review snapshot: ${String(error)}`);
  });
}

// Copied after every handle closed: a verifier never reads these, and a trial keeps them beside its own logs. The
// copies, not the live files, are also what the usage read below opens.
const databases = [
  ["pivot.sqlite", paths.STORAGE_PATH],
  ["telemetry.sqlite", paths.TELEMETRY_PATH],
] as const;
for (const [name, path] of databases) await copyFile(path, join(outDir, name)).catch(() => undefined);
// What Pivot posted to the person, thread by thread: the answers and notices a person would have read.
if (channel !== undefined) await writeFile(join(outDir, "sent.jsonl"), channel.sent.map((message) => JSON.stringify(message)).join("\n") + (channel.sent.length ? "\n" : ""));

// Tokens by role, from the conversations the closed database holds: a shared model between Main and an Executor is why
// the wrapper cannot be the source (a request names a model, not a conversation).
let usage: UsageSplit | null = null;
let usageError: string | undefined;
try {
  usage = usageFromPivotDatabase(join(outDir, "pivot.sqlite"));
} catch (error) {
  // The outcomes are the run's point; a missing token split must not throw them away, and it is reported, not hidden.
  usageError = error instanceof Error ? error.message : String(error);
  console.error(`pivot-run: tokens could not be read from pivot.sqlite (${usageError})`);
}

await writeFile(
  join(outDir, "result.json"),
  `${JSON.stringify(
    {
      startedAt,
      finishedAt: new Date().toISOString(),
      script: scriptPath,
      config: { path: configPath, main: built.mainModel, executor: built.executorModel, thinkingLevel: values.thinking ?? built.thinkingLevel, channel: channel !== undefined },
      turnLimit,
      wallClockMs,
      ...session,
      usage,
      ...(usageError === undefined ? {} : { usageError }),
    },
    null,
    2,
  )}\n`,
);
const outcomes = session.items.map((item) => `${item.id}=${item.outcome}`).join(" ");
console.log(`pivot-run: ${session.finished} after ${session.turns} turns; ${outcomes || "no items"}`);
process.exit(0);

// A core Ticket directory must point at the item's directory and nothing else: a stale link would put one item's work
// into another's files, which reads as a false completion with no other symptom.
async function linkTicket(workRootDir: string, ticketId: string, workDir: string): Promise<void> {
  await mkdir(workRootDir, { recursive: true });
  const link = join(workRootDir, ticketId);
  const existing = await lstat(link).catch(() => undefined);
  if (existing === undefined) {
    await symlink(workDir, link, "dir");
    return;
  }
  if (existing.isSymbolicLink()) {
    const [pointsTo, wanted] = await Promise.all([realpath(link), realpath(workDir)]);
    if (pointsTo === wanted) return;
    throw new Error(`ticket ${ticketId} already points at ${pointsTo}, not ${wanted}`);
  }
  throw new Error(`ticket ${ticketId} exists as a directory, so it cannot be linked to ${workDir}`);
}

// The Executor is told its directory is <workRoot>/<ticketId>, but its bash runs in the item's own container, where that
// path does not exist. The same links are made there, so a command that names the path finds the item's files.
async function mirrorInItem(itemId: string, workRootDir: string, ticketIds: readonly string[], workDir: string): Promise<void> {
  const bx = await lstat("/usr/local/bin/bx").catch(() => undefined);
  if (bx === undefined) return;
  const links = ticketIds.map((id) => `ln -sfn '${workDir}' '${join(workRootDir, id)}'`).join(" && ");
  await promisify(execFile)("/usr/local/bin/bx", [itemId, `mkdir -p '${workRootDir}' && ${links}`]);
}

interface CountedTurns extends TurnCounter {
  begin(): void;
  end(): void;
}

// The session's own limit is a count of model turns: every request increments both counters before the provider is
// called, so "in flight" is true for exactly as long as Pivot can still change an outcome.
function turnCounter(): CountedTurns {
  let turns = 0;
  let inFlight = 0;
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  return {
    get turns() {
      return turns;
    },
    get inFlight() {
      return inFlight;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    begin() {
      turns++;
      inFlight++;
      notify();
    },
    end() {
      inFlight--;
      notify();
    },
  };
}

// Every model request is one turn, for Main and for an Executor alike. The Harness streams; its compaction asks for one
// simple completion. Both are wrapped, and every other Models method passes through untouched.
function countedModels(models: Models, counted: CountedTurns): Models {
  return new Proxy(models, {
    get(target, property, receiver) {
      const original = Reflect.get(target, property, receiver);
      if (typeof original !== "function") return original;
      if (property === "stream" || property === "streamSimple") {
        return (model: { provider: string; id: string }, context: unknown, options?: unknown) => {
          counted.begin();
          const stream = Reflect.apply(original, target, [model, context, options]) as { result(): Promise<unknown> };
          stream.result().then(
            () => counted.end(),
            () => counted.end(),
          );
          return stream;
        };
      }
      if (property === "complete" || property === "completeSimple") {
        return async (model: { provider: string; id: string }, context: unknown, options?: unknown) => {
          counted.begin();
          try {
            return await Reflect.apply(original, target, [model, context, options]);
          } finally {
            counted.end();
          }
        };
      }
      return original;
    },
  });
}
