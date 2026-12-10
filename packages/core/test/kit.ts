import { createHost } from "@earendil-works/chord";
import { mkdir } from "node:fs/promises";
import { after } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, JsonObject, Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";
import { registryReader } from "@earendil-works/pi-durable";
import type { Extension, HarnessOptions } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import type { CompactionSettings, Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import type { SpanOptions, TelemetryContext, TelemetrySpan } from "@earendil-works/pi-telemetry";
import { entryId, threadKey } from "@pivot/extension-api";
import type { ExecutorExtension, HostServices, Trigger, WatchdogFactory } from "@pivot/extension-api";
import { defineAgentFacet, DurableExtensions, definePivotExtensionFacet, PivotExtensions } from "@pivot/extension-api/chord";
import { createFakeHostServices, createFakeMessenger, type FakeMessenger, WAIT_MS, within } from "@pivot/extension-api/testing";
import { pivotExtension as codingTools } from "@pivot/coding-tools";
import { createPivotCore, type IdentityResolution } from "../src/index.ts";
import { displayIdOf, slugOf, ticketIdFrom } from "../src/slug.ts";
import { titleOf } from "../src/messages.ts";
import type { BuiltinExecutorOptions, PivotCoreOptions, PivotEvent, PivotProbe, PivotTestHooks, RunningPivot } from "../src/index.ts";

export const ctx = BACKGROUND_CONTEXT;
// The entry id the kit gives the single `executor` extension of a StartConfig.
const TEST_EXECUTOR_ID = "test";
export const SOURCE = { entry: entryId("fake-messenger") };

export type Last = { readonly role: string; readonly text: string };

function toLast(message: Message): Last {
  const content = message.content as string | { type: string; text?: string }[];
  const text = typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
  return { role: message.role, text };
}

export function lastOf(messages: readonly Message[]): Last {
  const last = messages.findLast((message) => (message.role as string) !== "system");
  return last ? toLast(last) : { role: "none", text: "" };
}

// Every non-system message of one model call, oldest first, the way `lastOf` maps one: a duplicate Trigger or Report
// card mid-conversation stays visible, where `lastOf` would only ever see the last one.
export function conversationOf(messages: readonly Message[]): Last[] {
  return messages.filter((message) => (message.role as string) !== "system").map(toLast);
}

export const say = (text: string): AssistantMessage => fauxAssistantMessage([fauxText(text)]);
export const call = (name: string, args: Parameters<typeof fauxToolCall>[1]): AssistantMessage =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

export function parseTrigger(text: string): { ref: string; thread: string } | undefined {
  const match = /^\[trigger (\S+)\] .* in thread (\S+)/.exec(text);
  return match ? { ref: match[1]!, thread: match[2]! } : undefined;
}

// What create_ticket's result says: the Ticket and the Thread that has nothing in it yet. A Main written by a test reads
// it the way the real one does, taking the thread to answer in from here rather than from the trigger it came from.
export function parseCreateResult(text: string): { displayId: string; thread: string } | undefined {
  const match = /^ticket (\S+) (?:created|already existed); its thread is (\S+);/.exec(text);
  return match ? { displayId: match[1]!, thread: match[2]! } : undefined;
}

// The `[ticket … created …]` entry the core writes right after create_ticket returns: Main's own record of that call,
// which lands in the same request just after the tool result. A scripted Main that routes on the last message reads it
// as the step that follows the tool result.
function parseCreatedEntry(text: string): { displayId: string; thread: string } | undefined {
  const match = /^\[ticket (\S+) created from \S+; its thread is (\S+)\]/.exec(text);
  return match ? { displayId: match[1]!, thread: match[2]! } : undefined;
}

// The Ticket a Main call was just told it opened, from either form: the tool result itself or the creation entry after it.
export function openedIn(last: Last): { displayId: string; thread: string } | undefined {
  if (last.role === "toolResult") return parseCreateResult(last.text);
  if (last.role === "user") return parseCreatedEntry(last.text);
  return undefined;
}

// The id a tool shows for a Ticket created with `brief`: `<slug>-<ticketId>`, from the title's slug (src/slug.ts).
export const shownAs = (ticketId: string, brief: string): string => displayIdOf(ticketId, slugOf(titleOf(brief)));

// Whether this relay names this Ticket: the header shows `<slug>-<ticketId>`, so the id is taken out before comparing.
export const relayNames = (text: string, ticketId: string): boolean => ticketIdFrom(/^\[report ticket (\S+)\]/.exec(text)?.[1] ?? "") === ticketId;

// The relay names the Ticket `<slug>-<ticketId>`; the parser returns the bare id, so a test can compare it with what the core recorded.
// A news report is a `progress` Report with NOTE_MARK after the state, so the parser takes it when it is there and every
// other state's line is unchanged.
export function parseReport(text: string): { ticketId: string; thread: string; body: string } | undefined {
  const match = /^\[report ticket (\S+)\] state: \w+(?: \(a note from the executor, not a heartbeat\))?; reply in thread (\S+)\n([^\n]*)/.exec(text);
  return match ? { ticketId: ticketIdFrom(match[1]!), thread: match[2]!, body: match[3]! } : undefined;
}

export const CONSOLE_SOURCE = { entry: entryId("console") };
export const CONSOLE_THREAD = threadKey("console:chat-1");

export function consoleTrigger(triggerId: string, text: string, thread = CONSOLE_THREAD): Trigger {
  return { source: CONSOLE_SOURCE, triggerId, threadKeys: [thread], author: { id: "person" }, text, addressed: true, receivedAt: 1_000, raw: {} };
}

export const PLAIN_REPORT = /^\[report ticket (\S+)\] state: \w+(?: \(a note from the executor, not a heartbeat\))?; answer in plain text in this conversation\n([^\n]*)/;

export function mainThatAnswersInText() {
  return scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = PLAIN_REPORT.exec(last.text);
    if (report) return say(`The result: ${report[2]}`);
    return say("ok");
  });
}

export interface Scripted {
  readonly factory: FauxResponseFactory;
  readonly calls: Last[];
  // Every call's full message list (minus system messages), oldest first: `conversations[i]` is the call `calls[i]` saw.
  readonly conversations: Last[][];
  whenCalls(count: number): Promise<void>;
}

export function scripted(router: (last: Last, index: number, options: { readonly signal?: AbortSignal } | undefined) => AssistantMessage | Promise<AssistantMessage>): Scripted {
  const calls: Last[] = [];
  const conversations: Last[][] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  return {
    calls,
    conversations,
    factory: async (context, options) => {
      const last = lastOf(context.messages);
      calls.push(last);
      conversations.push(conversationOf(context.messages));
      for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve();
      return router(last, calls.length - 1, options);
    },
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
  };
}

interface QuiesceOptions {
  // How often to re-check, in ms.
  readonly pollMs?: number;
  readonly deadlineMs?: number;
}

// Resolves once the world is idle on two checks a `pollMs` apart in a row: no Durable task can run or is running
// (`probe.active()` false), no Receipt is waiting to send, and, when given a messenger, no Trigger is still
// unacknowledged. A single idle sample is not enough: a follow story's next model call can start between one post
// landing and the next being read (review finding 1), so the check requires the same idle reading twice.
export async function quiesce(pivot: { readonly probe: PivotProbe }, messenger?: FakeMessenger, options: QuiesceOptions = {}): Promise<void> {
  const pollMs = options.pollMs ?? 5;
  const deadlineMs = options.deadlineMs ?? WAIT_MS;
  const busy = async (): Promise<string | undefined> => {
    if (pivot.probe.active()) return "a Durable task can run or is running";
    if ((await pivot.probe.pendingReceipts()).length > 0) return "a Receipt is still pending";
    if (messenger && messenger.unacknowledged.length > 0) {
      // A real platform retries an unacked delivery on reconnect; the fake's unacknowledged bookkeeping only clears
      // the same way, by redelivering. The retry is idempotent: Pivot's own dedupe (TriggerDoc.received) answers a
      // repeat without reprocessing it.
      await messenger.redeliverUnacknowledged();
      if (messenger.unacknowledged.length > 0) return "a Trigger is still unacknowledged";
    }
    return undefined;
  };
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const first = await busy();
    if (first === undefined) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      const second = await busy();
      if (second === undefined) return;
    }
    if (Date.now() > deadline) throw new Error(`quiesce: timed out waiting for idle, still busy: ${(await busy()) ?? "unknown"}`);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// The shared wait (`@pivot/extension-api/testing`), under the name the core's tests already use.
export { within as withTimeout };

export interface ObservedTelemetry extends TelemetryContext {
  readonly inner: InMemoryTelemetryContext;
  waitEnded(name: string, count?: number): Promise<void>;
  endedCount(name: string): number;
  // Re-checks the predicate after every ended span (the core ends one at each step that matters) until it holds.
  waitFor(predicate: () => Promise<boolean>, what: string): Promise<void>;
}

export function observedTelemetry(): ObservedTelemetry {
  const inner = new InMemoryTelemetryContext();
  const ended = new Map<string, number>();
  const waiters: { name: string; count: number; resolve: () => void }[] = [];
  const listeners = new Set<() => void>();
  return {
    inner,
    get metrics() {
      return inner.metrics;
    },
    get propagation() {
      return inner.propagation;
    },
    startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
      return inner.startSpan(options, async (span) => {
        try {
          return await callback(span);
        } finally {
          const count = (ended.get(options.name) ?? 0) + 1;
          ended.set(options.name, count);
          for (const waiter of waiters) if (waiter.name === options.name && count >= waiter.count) waiter.resolve();
          for (const listener of [...listeners]) listener();
        }
      });
    },
    waitFor(predicate, what) {
      let release = (): void => {};
      const holds = new Promise<void>((resolve, reject) => {
        let checking = false;
        let again = false;
        let done = false;
        const check = (): void => {
          if (done) return;
          if (checking) {
            again = true;
            return;
          }
          checking = true;
          void (async () => {
            try {
              do {
                again = false;
                if (await predicate()) {
                  done = true;
                  listeners.delete(check);
                  resolve();
                  return;
                }
              } while (again);
            } catch (error) {
              done = true;
              listeners.delete(check);
              reject(error);
            } finally {
              checking = false;
            }
          })();
        };
        release = () => {
          done = true;
          listeners.delete(check);
        };
        listeners.add(check);
        check();
      });
      return within(holds, what).finally(release);
    },
    waitEnded(name, count = 1) {
      if ((ended.get(name) ?? 0) >= count) return Promise.resolve();
      return within(new Promise<void>((resolve) => waiters.push({ name, count, resolve })), `${count} ended ${name} span(s)`);
    },
    endedCount: (name) => ended.get(name) ?? 0,
  };
}

export const failingExecutorScript = () => scripted(() => say("unused"));

// The host's mapping (packages/host assemble.ts workDirEnv), which the core cannot import: a conversation's cwd becomes a local environment.
export const workDirEnv: NonNullable<HarnessOptions["env"]> = async (target) => {
  if (!target.cwd) return undefined;
  await mkdir(target.cwd, { recursive: true });
  return new NodeExecutionEnv({ cwd: target.cwd });
};

export interface StartConfig {
  readonly main: Scripted;
  readonly exec?: Scripted;
  // The `api` both faux providers report, "faux-main" and "faux-exec" when absent: a hook that keys on the provider's API sees it.
  readonly providerApi?: string;
  // Absent: no Executor extension is loaded and the core runs Tickets on its built-in Executor (needs `builtin`).
  readonly executor?: ExecutorExtension;
  // More Executor entries by id, loaded next to `executor` (entry id TEST_EXECUTOR_ID). `defaultExecutor` picks the default entry id.
  readonly executors?: Readonly<Record<string, ExecutorExtension>>;
  readonly defaultExecutor?: string;
  readonly builtin?: BuiltinExecutorOptions;
  // Main's working directory, as the host passes the agent home. Absent: Main has no environment for its path tools.
  readonly mainWorkDir?: string;
  // The image processor the host hands every entry (HostServices.images): what `read` prepares a large image with.
  readonly images?: HostServices["images"];
  readonly env?: HarnessOptions["env"];
  readonly messenger?: FakeMessenger;
  // No messenger is loaded: the fake one is only an object the test may ignore. Triggers come from `core.receive`.
  readonly messengerless?: boolean;
  // `composed.homeChannel`: the entry that answers for a new Thread when its own source has none.
  readonly homeChannel?: string;
  readonly storage?: Storage;
  // A Durable extension contributed by a main-scoped agent entry: it is loaded as an entry's facet and named in
  // `mainExtensions`, exactly as compose.ts and main.ts do it.
  readonly mainAgent?: Extension;
  // Coding-tool entries to install beside the built-in Executor's own bundle: each is `@pivot/coding-tools`'s tool,
  // wired the way main.ts wires a settings entry (agent-entries.ts). `scope` decides which bundle gets it.
  readonly codingTools?: readonly {
    readonly tool: "bash" | "read" | "write" | "edit" | "codemode";
    readonly scope?: "main" | "executor" | "both";
    readonly inlineBudget?: number;
    // bash only: how long a command may hold its call before it keeps running as a background job, in either role.
    // Tests use 1 to 2 seconds.
    readonly backgroundSeconds?: number;
  }[];
  readonly telemetry?: TelemetryContext;
  readonly testHooks?: PivotTestHooks;
  readonly restartLimit?: number;
  // `runtime.planApproval`: whether a proposed plan card waits for a person or is auto-approved. Tests default to off so
  // the suite's scripted Main need not approve every plan; a test that exercises the approval gate passes "on" (and
  // `autoPlan: false` when it scripts a create_ticket with no plan on purpose).
  readonly planApproval?: "on" | "off";
  // The tests' shortcut for the create gate: a scripted Main that calls create_ticket without a planId is given a
  // synthesized plan first, then the same call with its planId. Only used when `requirePlan` is on; gate tests pass false.
  readonly autoPlan?: boolean;
  // Whether create_ticket requires an approved plan in this Pivot. Tests default false, so the many direct core calls need
  // no scripted plan; the gate's own tests pass true, exactly as a deployment runs.
  readonly requirePlan?: boolean;
  // `runtime.planGate`: whether the card's unmet required criteria block completion (`required`) or are recorded only
  // (`off`, the core's default). The plan tests that pin blocking pass `required`.
  readonly planGate?: "off" | "required";
  // `runtime.planRetryLimit`: returns of a failing Ready before the Inbox question. Absent: the core's 1.
  readonly planRetryLimit?: number;
  readonly watchdogs?: readonly WatchdogFactory[];
  readonly onWatchdogError?: (error: unknown) => void;
  // The faux Main model's context window (default 128000) and Durable's compaction policy for the Main Session. @slice S8
  readonly mainContextWindow?: number;
  // How fast the faux Main streams its answer, in tokens per second; absent: as fast as a microtask can go.
  readonly mainTokensPerSecond?: number;
  // The faux Executor model's context window (default 128000).
  readonly execContextWindow?: number;
  readonly compaction?: CompactionSettings;
  readonly outboxSweepMs?: number;
  // How long a new Ticket's thread may stay silent before the core's held opening line goes out (outbox.ts).
  readonly openNoticeDelayMs?: number;
  readonly resumeWaitMs?: number;
  readonly onReport?: (report: { readonly kind: string; readonly error: unknown }) => void;
  readonly onEvent?: (event: PivotEvent) => void;
  // The reply nudge (reply-nudge.ts), off unless a test asks for it, as in the core.
  readonly replyNudge?: boolean;
  // The loop stop (loop-stop.ts): passed to the core as given, so absent stays absent; off unless a test asks for it.
  readonly mainLoopRounds?: number;
  readonly now?: () => number;
  // codemode in the Main Session (`.scratch/codemode/issues/02`). Absent: off.
  readonly mainCodemode?: boolean;
  readonly mainCodemodeInlineBudget?: number;
  // The zone the read tools render times in; absent: UTC, the text every test asserted before the setting existed.
  readonly timeZone?: string;
  // Prompt layers, appended after the core text; absent: unchanged, byte for byte.
  readonly mainPromptSuffix?: string;
  readonly executorPromptSuffix?: string;
  // The host's per-Ticket repository worktrees; absent: create_ticket refuses a workspace.
  readonly workspaces?: PivotCoreOptions["workspaces"];
  readonly mainModel?: { readonly provider: string; readonly modelId: string };
  readonly thinkingLevel?: "low" | "medium" | "high";
  // The host's resolved map a stored package name now reads as (03's identity migration, migrate-identity.ts).
  readonly migrateIdentity?: Readonly<Record<string, IdentityResolution>>;
  // The deployment name, which decides where a background shell job's files live. Default "test".
  readonly instance?: string;
  // The built-in Executor's `bash` entry: how long a command may hold its call before it keeps running as a job.
  // Default: the tool's own 60. Tests use 1 to 2 seconds.
  readonly bashBackgroundSeconds?: number;
}

const repeat = <T>(item: T, count = 200): T[] => Array.from({ length: count }, () => item);

// A failing assertion between `startPivot` and a test's own `.stop()` otherwise leaves the Pivot (its Durable tasks,
// timers, and Chord host) running past the test, so a run without --test-force-exit never exits. Every open tracks
// itself here and the file's `after` hook stops whatever a failure left behind; a normal `.stop()` call untracks itself
// first, so this never double-closes a Pivot a test already stopped.
const live = new Set<() => Promise<void>>();
after(async () => {
  for (const stop of [...live]) await stop().catch(() => {});
});

// Wraps a pivot's own `stop`, shared by every `startPivot`-shaped factory in this directory (kit.ts, stop-kit.ts), so
// one `after` hook here releases whatever a failing assertion left open in any of them.
export function trackStop(doStop: () => Promise<void>): () => Promise<void> {
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    live.delete(stop);
    await doStop();
  };
  live.add(stop);
  return stop;
}

export async function startPivot(config: StartConfig) {
  const messenger = config.messenger ?? createFakeMessenger();
  const models = createModels();
  const mainWindow = config.mainContextWindow === undefined ? {} : { contextWindow: config.mainContextWindow, maxTokens: 512 };
  const mainFaux = fauxProvider({
    provider: "faux-main",
    api: config.providerApi ?? "faux-main",
    models: [{ id: "main-2", ...mainWindow }, { id: "main-1", ...mainWindow }],
    ...(config.mainTokensPerSecond === undefined ? {} : { tokensPerSecond: config.mainTokensPerSecond }),
  });
  const execFaux = fauxProvider({ provider: "faux-exec", api: config.providerApi ?? "faux-exec", models: [{ id: "exec-1", ...(config.execContextWindow === undefined ? {} : { contextWindow: config.execContextWindow, maxTokens: 512 }) }, { id: "exec-2" }] });
  models.setProvider(mainFaux.provider);
  models.setProvider(execFaux.provider);
  mainFaux.setResponses(repeat(config.requirePlan === true && config.autoPlan !== false ? planBeforeCreate(config.main.factory) : config.main.factory));
  execFaux.setResponses(repeat((config.exec ?? failingExecutorScript()).factory));

  const agentHome = config.builtin?.agentHome ?? "/tmp/pivot-test-home";
  const toolEntry = (tool: string, scope: string, inlineBudget?: number, backgroundSeconds?: number): Extension =>
    codingTools.create(
      {
        tool: tool as never,
        scope: scope as never,
        ...(inlineBudget === undefined ? {} : { inlineBudget: String(inlineBudget) }),
        ...(backgroundSeconds === undefined ? {} : { backgroundSeconds }),
      },
      createFakeHostServices({ agentHome, instance: config.instance ?? "test", ...(config.images === undefined ? {} : { images: config.images }) }),
    ).agent!.durable;
  const bashExtension = toolEntry("bash", "executor", undefined, config.bashBackgroundSeconds);
  // Every coding-tool entry this test installs, for the bundle that asked for it.
  const toolEntries = (scope: "main" | "executor") =>
    (config.codingTools ?? [])
      .filter((entry) => (entry.scope ?? "executor") === scope || (entry.scope ?? "executor") === "both")
      // The durable extension's own name, as `agentBundles` reads it from the registry: codemode names itself "codemode".
      .map((entry) => ({ tool: entry.tool, name: toolEntry(entry.tool, entry.scope ?? "executor", entry.inlineBudget, entry.backgroundSeconds).name }));
  const entries: Record<string, ExecutorExtension> = { ...(config.executor ? { [TEST_EXECUTOR_ID]: config.executor } : {}), ...config.executors };
  const core = createPivotCore({
    models,
    mainModel: config.mainModel ?? { provider: "faux-main", modelId: "main-1" },
    executorModel: { provider: "faux-exec", modelId: "exec-1" },
    ...(config.thinkingLevel ? { thinkingLevel: config.thinkingLevel } : {}),
    ...(Object.keys(entries).length === 0 ? {} : { executors: Object.fromEntries(Object.entries(entries).map(([id, extension]) => [id, { extension: extension.name }])) }),
    ...(config.defaultExecutor !== undefined ? { defaultExecutor: config.defaultExecutor } : config.executor ? { defaultExecutor: TEST_EXECUTOR_ID } : {}),
    // The `bash` tool is an agent entry now, so the kit wires it exactly as a deployment does: the host hands the
    // built-in Executor the entry's extension name and loads its facet below.
    ...(config.builtin
      ? { builtinExecutor: { ...config.builtin, agentExtensions: [bashExtension.name, ...toolEntries("executor").map((entry) => entry.name)] } }
      : {}),
    ...(config.env ? { env: config.env } : {}),
    ...(config.mainWorkDir ? { mainWorkDir: config.mainWorkDir } : {}),
    messengers: config.messengerless ? [] : [messenger.name],
    ...(config.homeChannel === undefined ? {} : { homeChannel: config.homeChannel }),
    ...(config.mainAgent === undefined && toolEntries("main").length === 0
      ? {}
      : { mainExtensions: [...(config.mainAgent === undefined ? [] : [config.mainAgent.name]), ...toolEntries("main").map((entry) => entry.name)] }),
    ...(config.telemetry ? { telemetry: config.telemetry } : {}),
    ...(config.restartLimit === undefined ? {} : { restartLimit: config.restartLimit }),
    planApproval: config.planApproval ?? "off",
    planRequired: config.requirePlan === true,
    ...(config.planGate === undefined ? {} : { planGate: config.planGate }),
    ...(config.planRetryLimit === undefined ? {} : { planRetryLimit: config.planRetryLimit }),
    ...(config.timeZone === undefined ? {} : { timeZone: config.timeZone }),
    ...(config.watchdogs ? { watchdogs: config.watchdogs } : {}),
    ...(config.onWatchdogError ? { onWatchdogError: config.onWatchdogError } : {}),
    ...(config.compaction === undefined ? {} : { compaction: config.compaction }),
    ...(config.now ? { now: config.now } : {}),
    outboxSweepMs: config.outboxSweepMs ?? 0,
    ...(config.openNoticeDelayMs === undefined ? {} : { openNoticeDelayMs: config.openNoticeDelayMs }),
    ...(config.resumeWaitMs === undefined ? {} : { resumeWaitMs: config.resumeWaitMs }),
    ...(config.onReport ? { onReport: config.onReport as never } : {}),
    ...(config.onEvent ? { onEvent: config.onEvent } : {}),
    ...(config.replyNudge === true ? { replyNudge: true } : {}),
    ...(config.mainLoopRounds === undefined ? {} : { mainLoopRounds: config.mainLoopRounds }),
    ...(config.mainCodemode === true ? { mainCodemode: true } : {}),
    ...(config.mainCodemodeInlineBudget === undefined ? {} : { mainCodemodeInlineBudget: config.mainCodemodeInlineBudget }),
    ...(config.mainPromptSuffix === undefined ? {} : { mainPromptSuffix: config.mainPromptSuffix }),
    ...(config.executorPromptSuffix === undefined ? {} : { executorPromptSuffix: config.executorPromptSuffix }),
    ...(config.workspaces === undefined ? {} : { workspaces: config.workspaces }),
    ...(config.migrateIdentity === undefined ? {} : { migrateIdentity: config.migrateIdentity }),
    testHooks: { ...config.testHooks, onOpen(probe) { probes.push(probe); config.testHooks?.onOpen?.(probe); } },
  });
  const probes: PivotProbe[] = [];
  const hostErrors: unknown[] = [];
  const host = createHost({ onError: (error) => void hostErrors.push(error) });
  const report = await host.load(
    [
      { name: "@pivot/core", facet: core.facet },
      ...(config.builtin ? [{ name: "@pivot/coding-tools__tool-bash", facet: defineAgentFacet(bashExtension) }] : []),
      ...(config.codingTools ?? []).map((entry) => ({
        name: `@pivot/coding-tools__tool-${entry.tool}`,
        facet: defineAgentFacet(toolEntry(entry.tool, entry.scope ?? "executor", entry.inlineBudget, entry.backgroundSeconds)),
      })),
      ...(config.mainAgent === undefined ? [] : [{ name: `@pivot/test-main-agent__agent`, facet: defineAgentFacet(config.mainAgent) }]),
      ...(config.messengerless ? [] : [{ name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) }]),
      ...Object.entries(entries).map(([id, extension]) => ({ name: `@pivot/test-executor-${id}`, facet: definePivotExtensionFacet(extension, { entryId: extension.name }) })),
    ],
    ctx,
  );
  if (report.failed.length > 0) throw new Error(`facets failed to load: ${JSON.stringify(report.failed)}`);
  await host.registry(PivotExtensions, ctx);
  const durable = await host.registry(DurableExtensions, ctx);
  const registry = registryReader(durable, ctx);
  const storage = config.storage ?? new MemoryStorage();
  const running: RunningPivot = await core.open({ storage, registry });

  const stop = trackStop(async () => {
    await running.close();
    await host.close(ctx);
  });

  return {
    messenger,
    get probe(): PivotProbe {
      return probes[0]!;
    },
    running,
    pivot: core,
    // The Chord host the facets were loaded into, for a test that hot-reloads an extension.
    chord: host,
    core: running.core,
    mainFaux,
    execFaux,
    storage,
    hostErrors,
    stop,
  };
}

export type Started = Awaited<ReturnType<typeof startPivot>>;

export async function withPivot<T>(config: StartConfig, body: (pivot: Started) => Promise<T>): Promise<T> {
  const pivot = await startPivot(config);
  try {
    return await body(pivot);
  } finally {
    await pivot.stop();
  }
}

// A Ticket's first Assignment has started. Creating a Ticket posts nothing, so a story that used to wait for the start
// notice's send waits for this instead: a Report before it is ignored.
export function whenAssigned(pivot: Started, telemetry: ObservedTelemetry, ticketId: string): Promise<void> {
  return telemetry.waitFor(async () => ((await pivot.core.read({ kind: "ticket", ticketId }))?.assignments ?? 0) >= 1, `the Assignment of ${ticketId} to start`);
}

// A ThreadView reduced to what it subscribes: the tests that compare subscriptions are not about when the thread last
// heard a message (`lastMessageAt`).
export const subscriptionsOf = (view: { readonly threadKey: string; readonly tickets: readonly string[] } | undefined) =>
  view === undefined ? undefined : { threadKey: view.threadKey, tickets: view.tickets };


// A scripted Main that calls create_ticket without a plan is first given a plan, then the same call with its planId: the
// create gate is real, and every test's Main still reads as one that plans before it opens a ticket. With approval on a
// test scripts the plan and its approval itself (`autoPlan: false`), since a model cannot approve.
function planBeforeCreate(factory: FauxResponseFactory): FauxResponseFactory {
  let pending: JsonObject[] = [];
  return async (context, options, state, model) => {
    const seen = conversationOf(context.messages);
    if (pending.length > 0 && seen.at(-1)?.role === "toolResult") {
      const plans = seen.filter((message) => message.role === "toolResult" && /^plan plan-\S+ rev /.test(message.text)).slice(-pending.length);
      if (plans.length === pending.length) {
        const batch = pending;
        pending = [];
        return fauxAssistantMessage(
          plans.map((plan, index) => {
            const planId = /^plan (plan-\S+)/.exec(plan.text)?.[1];
            if (planId === undefined) throw new Error("test kit: the plan result named no planId");
            return fauxToolCall("create_ticket", { ...batch[index]!, planId });
          }),
          { stopReason: "toolUse" },
        );
      }
    }
    const response = await factory(context, options, state, model);
    const creates: AssistantMessage["content"][number][] = [];
    const others: AssistantMessage["content"][number][] = [];
    for (const part of response.content) {
      if (part.type !== "toolCall" || part.name !== "create_ticket") {
        others.push(part);
        continue;
      }
      if ("planId" in part.arguments && part.arguments.planId !== undefined) {
        others.push(part);
        continue;
      }
      creates.push(part);
    }
    if (creates.length === 0) return response;
    const calls = creates.filter((part) => part.type === "toolCall");
    pending = calls.map((part) => part.arguments);
    // The turn's other calls stay in it: only the creates wait for the card they are given.
    return fauxAssistantMessage(
      [...others, ...calls.map((part) => fauxToolCall("plan", planInputFor(part.arguments)))],
      { stopReason: "toolUse" },
    );
  };
}

// The smallest card a create_ticket call can be opened from: its brief as the goal, one deliverable, one command that
// always passes. The tests assert on the ticket, not on this card, unless they wrote their own.
function planInputFor(args: JsonObject): JsonObject {
  const brief = typeof args.brief === "string" ? args.brief : "";
  const title = typeof args.title === "string" && args.title.trim() !== "" ? args.title : brief.split("\n")[0]!.slice(0, 60);
  return {
    title,
    goal: brief,
    inputs: [brief],
    deliverables: [{ path: ".", kind: "dir" }],
    stop: "the brief is done",
    criteria: [{ id: "C1", statement: "the checks pass", kind: "command", check: { cmd: ["true"] } }],
  };
}
