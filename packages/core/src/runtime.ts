import { isDeepStrictEqual } from "node:util";
import { defineFacet, keyedEntries, type Facet, type Principal } from "@earendil-works/chord";
import { copyJson } from "@earendil-works/chord/json";
import type { ConversationId, RegistryReader, Storage } from "@earendil-works/pi-durable";
import {
  createRegistry,
  defineExtension,
  type Extension,
  Harness,
  ReadOnlySession,
  SessionFailed,
  StorageRequestError,
} from "@earendil-works/pi-durable";
import { NOOP_TELEMETRY_CONTEXT } from "@earendil-works/pi-telemetry";
import type { ExtensionHandle, SourceContext, Trigger, WatchdogFactory } from "@pivot/extension-api";
import { DEFAULT_TIME_ZONE, threadKey as makeThreadKey } from "@pivot/extension-api";
import { DurableExtensions, PivotExtensions } from "@pivot/extension-api/chord";
import type { PivotExtensionTable } from "@pivot/extension-api/chord";
import type { ConsoleCore, ReadQuery, S4Core } from "./api.ts";
import { createTicket } from "./create-ticket.ts";
import { createCompactionHook } from "./compaction.ts";
import { CTX } from "./ctx.ts";
import { deliver } from "./deliver.ts";
import { CoreError } from "./errors.ts";
import { abortMain } from "./abort-main.ts";
import { createFailpoint } from "./failpoints.ts";
import { createJobTask } from "./job-task.ts";
import { killJob, listJobs } from "./jobs.ts";
import { createInstructionsNoticeHook } from "./instructions-notice.ts";
import { createMainCacheHook } from "./main-cache.ts";
import { createReplyNudgeHook } from "./reply-nudge.ts";
import { appendPrompt, MAIN_PROMPT } from "./messages.ts";
import type { LiveSettings, PivotCore, PivotCoreOptions, RunningPivot } from "./options.ts";
import { createProbe } from "./probe.ts";
import { setAgent } from "./agent-settings.ts";
import { readEntries, watchEntries } from "./entries.ts";
import { read } from "./read.ts";
import { receive } from "./receive.ts";
import { noticeFaulted, recoverAssignments, startOutboxSweeper } from "./recovery.ts";
import { reconcileExecutors } from "./executor-sessions.ts";
import { reply } from "./reply.ts";
import { progress } from "./progress.ts";
import { report } from "./report.ts";
import { retry } from "./retry.ts";
import type { Runtime } from "./runtime-context.ts";
import { migrateIdentity } from "./migrate-identity.ts";
import { listCursors, seedCursor } from "./source-cursors.ts";
import { stop } from "./stop.ts";
import { createTicketSpans } from "./telemetry.ts";
import { createTicketTasks } from "./ticket-task.ts";
import { closeWatchdogs, closeWithWatchdogs, startWatchdogs } from "./watchdogs.ts";
import { builtinExecutorExtensions, createBuiltinExecutor } from "./builtin-executor.ts";
import { checkExecutorOptions, createExecutorSet } from "./executors.ts";
import type { TicketInput } from "./ticket-types.ts";
import { createCoreExtensions } from "./tools.ts";

export type { BuiltinExecutorOptions, ExecutorEntryOptions, LiveSettings, PivotCore, PivotCoreOptions, RunningPivot } from "./options.ts";

type Shared = { current?: Runtime; table?: PivotExtensionTable };

function translate(error: unknown, ended: boolean): unknown {
  if (error instanceof CoreError) return error;
  if (ended || error instanceof SessionFailed || error instanceof StorageRequestError || error instanceof ReadOnlySession) {
    const message = error instanceof Error ? error.message : String(error);
    return new CoreError("unavailable", `Pivot is unavailable: ${message}`, { cause: error });
  }
  return error;
}

function createApi(
  runtime: Runtime,
  flags: { closing: boolean; ended: boolean },
  harness: Harness,
): { api: ConsoleCore; guarded: <T>(body: () => Promise<T>) => Promise<T> } {
  async function guarded<T>(body: () => Promise<T>): Promise<T> {
    if (flags.closing) throw new CoreError("unavailable", "Pivot is closing");
    try {
      return await body();
    } catch (error) {
      if (error instanceof CoreError) throw error;
      throw translate(error, flags.ended || (await sessionEnded()));
    }
  }
  // A failed commit rejects its caller first; the session's end follows within the same turn of the event loop.
  async function sessionEnded(): Promise<boolean> {
    return Promise.race([
      harness.closed.then(() => true),
      new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
    ]);
  }
  const api: ConsoleCore = {
    receive: (trigger, options) => guarded(async () => receive(runtime, trigger, options)),
    createTicket: (request) => guarded(() => createTicket(runtime, request)),
    deliver: (request) => guarded(() => deliver(runtime, request)),
    reply: (request) => guarded(() => reply(runtime, request)),
    report: (request) => guarded(() => report(runtime, request)),
    progress: (request) => guarded(() => progress(runtime, request)),
    stop: (request) => guarded(() => stop(runtime, request)),
    retry: (request) => guarded(() => retry(runtime, request)),
    read: <Q extends ReadQuery>(query: Q) => guarded(() => read(runtime, query)),
    entries: (query) => guarded(() => readEntries(runtime, query)),
    watchEntries: (input, listener) => guarded(() => watchEntries(runtime, input, listener)),
    setAgent: (input) => guarded(() => setAgent(runtime, input)),
    abortMain: () => guarded(() => abortMain(runtime)),
    jobs: () => guarded(() => listJobs(runtime)),
    killJob: (input) => guarded(() => killJob(runtime, input.jobId, "a person stopped it from the page")),
  };
  return { api, guarded };
}

export function createPivotCore(options: PivotCoreOptions): PivotCore {
  const shared: Shared = {};
  const currentRuntime = (): Runtime => {
    if (!shared.current) throw new CoreError("unavailable", "Pivot is not open");
    return shared.current;
  };

  checkExecutorOptions(options);
  // The built-in Executor is available whenever the host gave its paths, next to any Executor entries.
  const builtin =
    options.builtinExecutor !== undefined
      ? {
          // `maxTurns` is read at each Assignment, so `reconfigure` reaches Tickets that start later.
          extension: createBuiltinExecutor({
            ...options.builtinExecutor,
            get maxTurns() {
              return options.builtinExecutor?.maxTurns;
            },
          }),
          extensions: builtinExecutorExtensions(),
        }
      : undefined;

  const tasks = { ...createTicketTasks(currentRuntime), Job: createJobTask(currentRuntime) };
  const extensions = createCoreExtensions(currentRuntime, tasks);
  // Same extension name as before, so a root created by an earlier build already selects it (S8 contract, 3.6).
  const mainExtension = defineExtension({ ...extensions.main, hooks: [
      ...(extensions.main.hooks ?? []),
      createCompactionHook(currentRuntime), createMainCacheHook(currentRuntime),
      createInstructionsNoticeHook(), ...(options.replyNudge === true ? [createReplyNudgeHook(currentRuntime)] : []),
    ],
  });
  const facet: Facet<Principal> = defineFacet((host) => {
    host.serve(PivotExtensions, {
      compose: (table, context) => {
        const composed: PivotExtensionTable = new Map(
          keyedEntries(table, (value) => value, context.report)
            .entries()
            .map(([name, item]) => [name, { extension: item.plugin, value: item.value }]),
        );
        shared.table = composed;
        return composed;
      },
    });
    host.serve(DurableExtensions, {
      compose: (table) => {
        const registry = createRegistry();
        registry.install(mainExtension);
        registry.install(extensions.executor);
        if (builtin) for (const extension of builtin.extensions) registry.install(extension);
        for (const entry of table) registry.install(entry.value);
        return registry.snapshot();
      },
    });
  });

  const sameModel = (a: { provider: string; modelId: string } | undefined, b: { provider: string; modelId: string }): boolean =>
    a !== undefined && a.provider === b.provider && a.modelId === b.modelId;

  // Writes the Main Session's model and thinking level only when they differ from the stored ones, so a no-op writes nothing.
  async function applyMainSettings(root: Runtime["root"]): Promise<void> {
    const stored = await root.agent(CTX);
    const thinkingLevel = options.thinkingLevel ?? "medium";
    const change = {
      ...(sameModel(stored.model, options.mainModel) ? {} : { model: options.mainModel }),
      ...(stored.thinkingLevel === thinkingLevel ? {} : { thinkingLevel }),
    };
    if (Object.keys(change).length > 0) await root.configure(change, CTX);
  }

  const mainPromptText = (): string => appendPrompt(options.mainPrompt ?? MAIN_PROMPT, options.mainPromptSuffix);

  // Writes Main's instructions only when the composed text differs from the stored one, so a reload that changes
  // nothing writes nothing. Durable applies `agent` only when it creates the conversation, so this is the one way an
  // edited prompt file reaches a Main Session that already exists.
  async function applyMainPrompt(root: Runtime["root"]): Promise<void> {
    const text = mainPromptText();
    if ((await root.agent(CTX)).instructions !== text) await root.configure({ instructions: text }, CTX);
  }

  // root() applies `agent` only when it creates the conversation, so a reopened root keeps the prompt, `cwd`, bundle
  // and model it was made with: re-apply them on every open, each only when it differs, so a restart that changes
  // nothing writes nothing.
  async function reconcileRoot(root: Runtime["root"], mainBundle: readonly Extension[]): Promise<void> {
    await applyMainPrompt(root);
    // Durable applies `cwd` only when it creates the conversation; a home that existed before Main had tools keeps none.
    if (options.mainWorkDir !== undefined && (await root.agent(CTX)).cwd !== options.mainWorkDir) {
      await root.configure({ cwd: options.mainWorkDir }, CTX);
    }
    // Durable applies `agent` only when it creates the conversation, so an agent entry added or removed after the root
    // exists reaches Main only here. Written only when the selection actually differs.
    const { extensions: storedExtensions, compaction } = await root.agent(CTX);
    const bundleNames = mainBundle.map((extension) => extension.name);
    if (Array.isArray(storedExtensions) && storedExtensions.join("\u0000") !== bundleNames.join("\u0000")) {
      await root.configure({ extensions: mainBundle }, CTX);
    }
    await applyMainSettings(root);
    // Compare with Durable's stored shape, which omits undefined properties, even in model overrides.
    const policy = options.compaction === undefined ? undefined : copyJson(options.compaction, { omitUndefinedProperties: true });
    if (!isDeepStrictEqual(compaction, policy)) await root.configure({ compaction: options.compaction ?? null }, CTX);
  }

  async function reconfigure(live: LiveSettings): Promise<void> {
    if (live.maxTurns != null && (!Number.isInteger(live.maxTurns) || live.maxTurns < 1)) {
      throw new RangeError("maxTurns must be an integer of 1 or more");
    }
    if (live.mainModel) options.mainModel = live.mainModel;
    if (live.executorModel) options.executorModel = live.executorModel;
    if (live.thinkingLevel) options.thinkingLevel = live.thinkingLevel;
    if (live.maxTurns !== undefined && options.builtinExecutor) options.builtinExecutor = { ...options.builtinExecutor, maxTurns: live.maxTurns ?? undefined };
    // ticket-task.ts reads `options.executorPromptSuffix` at each Assignment, so this reaches Tickets that start later.
    if (live.mainPromptSuffix !== undefined) options.mainPromptSuffix = live.mainPromptSuffix;
    if (live.executorPromptSuffix !== undefined) options.executorPromptSuffix = live.executorPromptSuffix;
    const running = shared.current;
    if (running) {
      await applyMainSettings(running.root);
      if (live.mainPromptSuffix !== undefined) await applyMainPrompt(running.root);
    }
  }

  async function open(input: { storage: Storage; registry: RegistryReader }): Promise<RunningPivot> {
    const table = shared.table;
    if (!table) {
      throw new Error("The Pivot extension table is not composed yet: read host.registry(PivotExtensions) before opening the core");
    }
    for (const [id, entry] of Object.entries(options.executors ?? {})) {
      if (table.get(entry.extension)?.value.kind !== "executor") throw new Error(`The executor extension "${entry.extension}" of entry "${id}" is not loaded`);
    }
    for (const name of options.messengers) {
      const value = table.get(name)?.value;
      if (value?.kind !== "surface" || value.triggerApi === undefined) throw new Error(`The messenger extension "${name}" is not loaded`);
    }
    if (!input.registry.snapshot().extension(mainExtension.name)) {
      throw new Error("The registry lacks the pivot.core extension: load the core facet into the Chord host");
    }
    // Main's bundle: the core's own, then the agent entries scoped to Main, in settings order. Main's codemode is an
    // agent entry of `@pivot/coding-tools` now (`.scratch/agent-entries/issues/02`), so the core adds no tool of its own.
    const mainBundle = [
      mainExtension,
      ...(options.mainExtensions ?? []).map((name) => {
        const extension = input.registry.snapshot().extension(name);
        if (!extension) throw new Error(`The agent extension "${name}" is not loaded`);
        return extension;
      }),
    ];

    await migrateIdentity(input.storage, options.migrateIdentity ?? {});
    const now = options.now ?? Date.now;
    const telemetry = options.telemetry ?? NOOP_TELEMETRY_CONTEXT;
    const harness = await Harness.open(
      input.storage,
      {
        models: options.models,
        registry: input.registry,
        telemetry,
        now,
        ...(options.env ? { env: options.env } : {}),
        ...(options.onReport ? { onReport: options.onReport } : {}),
        ...(options.restartLimit === undefined ? {} : { settings: { restartLimit: options.restartLimit } }),
      },
      CTX,
    );
    const mainPrompt = mainPromptText();
    const root = await harness.root(CTX, {
      agent: {
        model: options.mainModel,
        thinkingLevel: options.thinkingLevel ?? "medium",
        extensions: mainBundle,
        instructions: mainPrompt,
        ...(options.mainWorkDir === undefined ? {} : { cwd: options.mainWorkDir }),
        ...(options.compaction === undefined ? {} : { compaction: options.compaction }),
      },
    });
    await reconcileRoot(root, mainBundle);

    const flags = { closing: false, ended: false };
    const tails = new Map<string, Promise<void>>();
    const conversationTickets = new Map<number, string>();

    const runtime: Runtime = {
      harness,
      root,
      options,
      timeZone: options.timeZone ?? DEFAULT_TIME_ZONE,
      now,
      telemetry,
      spans: createTicketSpans(telemetry),
      ticketTask: tasks.Ticket,
      failpoint: createFailpoint(options.testHooks),
      get api() {
        return api;
      },
      driven: new Set<string>(),
      started: new Set<number>(),
      reportExtension(error) {
        try {
          options.onReport?.({ kind: "extension_error", error });
        } catch {
          // a reporting hook that throws must not change the outcome of the call it reports on
        }
      },
      emit(event) {
        try {
          options.onEvent?.(event);
        } catch {
          // a log listener that throws must not change the outcome of the step it reports on
        }
      },
      extensionTable: () => shared.table ?? table,
      trigger(name) {
        const extension = this.extensionTable().get(name)?.value;
        return extension?.kind === "surface" ? extension.triggerApi : undefined;
      },
      channel(name) {
        const extension = this.extensionTable().get(name)?.value;
        return extension?.kind === "surface" ? extension.channelApi : undefined;
      },
      homeChannel() {
        return options.homeChannel;
      },
      executors: createExecutorSet(options, builtin?.extension, () => shared.table ?? table),
      lock(key, body) {
        const run = (tails.get(key) ?? Promise.resolve()).then(body);
        const tail = run.then(
          () => undefined,
          () => undefined,
        );
        tails.set(key, tail);
        void tail.then(() => {
          if (tails.get(key) === tail) tails.delete(key);
        });
        return run;
      },
      async ticketOfConversation(id: ConversationId) {
        const known = conversationTickets.get(id);
        if (known !== undefined) return known;
        const ticketId = await harness.commit(async (tx) => {
          const conversation = await tx.conversation(id);
          const owner = conversation?.owner?.taskId;
          if (owner === undefined) return undefined;
          const task = await tx.task(owner);
          return task?.kind === "pivot.ticket" ? (task.input as unknown as TicketInput).ticketId : undefined;
        }, CTX);
        if (ticketId !== undefined) conversationTickets.set(id, ticketId);
        return ticketId;
      },
    };
    const { api, guarded } = createApi(runtime, flags, harness);

    shared.current = runtime;
    const handles: ExtensionHandle[] = [];
    const stopHandles = async (): Promise<void> => {
      for (const handle of handles.splice(0)) {
        try {
          await handle.stop();
        } catch {
          // an extension that cannot stop must not keep Pivot from closing, nor a reload from starting its successor
        }
      }
    };
    let extensionsStopped: Promise<void> | undefined;
    const stopExtensions = (): Promise<void> => {
      extensionsStopped ??= stopHandles();
      return extensionsStopped;
    };

    let sweeper: { stop(): Promise<void> } | undefined;
    const stopSweeper = async (): Promise<void> => {
      await sweeper?.stop();
    };

    const ended = harness.closed.then(async (end) => {
      flags.ended = true;
      await stopSweeper();
      await stopExtensions();
      await runtime.spans.closeAll();
      if (shared.current === runtime) shared.current = undefined;
      return end.kind === "closed" ? ({ kind: "closed" } as const) : ({ kind: "failed", error: end.error } as const);
    });

    const contextFor = (name: string): SourceContext => ({
      core: {
        report: async (request: Parameters<S4Core["report"]>[0]): Promise<void> => {
          await api.report(request);
        },
      },
      cursors: {
        list: (source) =>
          guarded(async () => {
            if (source.entry !== name) throw new CoreError("invalid_input", `cursors: the source ${source.entry} is not the entry ${name}`);
            return (await listCursors(runtime, source)).map((cursor) => ({ threadKey: makeThreadKey(cursor.threadKey), after: cursor.after }));
          }),
        seed: (source, threadKey, after) =>
          guarded(async () => {
            if (source.entry !== name) throw new CoreError("invalid_input", `cursors: the source ${source.entry} is not the entry ${name}`);
            await seedCursor(runtime, source, threadKey, after);
          }),
      },
    });

    // Starts each configured messenger from the extension table as it is now: at open, and again after an extension reload.
    async function startMessengers(): Promise<void> {
      for (const name of options.messengers) {
        const trigger = runtime.trigger(name);
        if (!trigger) continue;
        const handle = await trigger.start(async (trigger: Trigger) => {
          await api.receive(trigger);
        }, contextFor(name));
        if (handle) handles.push(handle);
      }
    }

    options.testHooks?.onOpen?.(createProbe(runtime));
    harness.resume();
    try {
      await recoverAssignments(runtime);
      await runtime.failpoint("recovery.after-assignments");
      // P6: before any Trigger can start new work, kill a pane the dead generation left alive.
      await reconcileExecutors(runtime, runtime.reportExtension);
      await startMessengers();
      sweeper = startOutboxSweeper(runtime);
      await noticeFaulted(runtime);
    } catch (error) {
      await stopSweeper();
      await stopExtensions();
      await harness.close(CTX);
      await ended;
      throw error;
    }
    const watchdogsFrom = (factories: readonly WatchdogFactory[]) => startWatchdogs({ core: api, closed: ended, factories, onError: options.onWatchdogError ?? runtime.reportExtension });
    let watchdogs = watchdogsFrom(options.watchdogs ?? []);
    // The Watchdogs stop on `ended` and `closed` waits for that stop, so neither waits on the other. It reads `watchdogs` after flags.ended is set, when a reload no longer replaces it.
    const closed = closeWithWatchdogs(ended, () => watchdogs);

    // Reloads run one at a time; close waits for the one in flight, so no handle it starts outlives the session.
    let restarting: Promise<void> = Promise.resolve();
    const restartSources = (input: { readonly watchdogs?: readonly WatchdogFactory[] } = {}): Promise<void> => {
      const run = restarting.then(async () => {
        if (flags.closing || flags.ended) throw new CoreError("unavailable", "Pivot is closing");
        await watchdogs.stop();
        await stopHandles();
        await startMessengers();
        // The session ended while they started: its own stop has already run, so stop what this reload started.
        if (flags.ended) {
          await stopHandles();
          throw new CoreError("unavailable", "Pivot closed during the reload");
        }
        if (input.watchdogs) options.watchdogs = input.watchdogs;
        watchdogs = watchdogsFrom(options.watchdogs ?? []);
      });
      restarting = run.catch(() => undefined);
      return run;
    };

    let closing: Promise<void> | undefined;
    return {
      core: api,
      closed,
      restartSources,
      close() {
        flags.closing = true;
        closing ??= (async () => {
          await restarting;
          await stopSweeper();
          await stopExtensions();
          try {
            await harness.close(CTX);
          } catch (error) {
            if (!flags.ended) throw error;
          }
          await closeWatchdogs(closed, watchdogs);
        })();
        return closing;
      },
    };
  }

  return { facet, open, reconfigure };
}
