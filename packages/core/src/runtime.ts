import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { defineFacet, keyedEntries, type Facet, type Principal } from "@earendil-works/chord";
import { copyJson } from "@earendil-works/chord/json";
import type { ConversationId, RegistryReader, Storage } from "@earendil-works/pi-durable";
import {
  createRegistry,
  type Extension,
  Harness,
  InboxDoc,
} from "@earendil-works/pi-durable";
import { NOOP_TELEMETRY_CONTEXT } from "@earendil-works/pi-telemetry";
import type { Activity, ExtensionHandle, SourceContext, Trigger, WatchdogFactory } from "@pivot/extension-api";
import { type AgentAPI, DEFAULT_TIME_ZONE, REPLY_POLICY_NAME, threadKey as makeThreadKey, type EntryId } from "@pivot/extension-api";
import { DurableExtensions, PivotExtensions } from "@pivot/extension-api/chord";
import type { PivotExtensionTable } from "@pivot/extension-api/chord";
import type { S4Core } from "./api.ts";
import { mainExtensionOf } from "./main-extension.ts";
import { CTX } from "./ctx.ts";
import { commonPolicy, composeHarnessSettings, contextWindowOf, mainCompactionOf } from "./harness-settings.ts";
import { CoreError } from "./errors.ts";
import { createFailpoint } from "./failpoints.ts";
import { createJobTask } from "./job-task.ts";
import { ticketJobRunning } from "./jobs.ts";
import { settleDecisionReplies } from "./main-questions.ts";
import { recoverCompactions } from "./manual-compaction.ts";
import { appendPrompt, MAIN_PROMPT } from "./messages.ts";
import type { LiveSettings, PivotCore, PivotCoreOptions, RunningPivot } from "./options.ts";
import { createProbe } from "./probe.ts";
import { noticeFaulted, recoverAssignments, startOutboxSweeper } from "./recovery.ts";
import { reconcileExecutors } from "./executor-sessions.ts";
import type { Runtime } from "./runtime-context.ts";
import { migrateIdentity } from "./migrate-identity.ts";
import { migrateInboxMarks } from "./migrate-inbox.ts";
import { migrateTicketNumbers } from "./ticket-names.ts";
import { migrateLatchWaits } from "./migrate-latch.ts";
import { migrateTicketRecords } from "./migrate-ticket-record.ts";
import { listCursors, seedCursor } from "./source-cursors.ts";
import { commitExtensionState, readExtensionState } from "./extension-state.ts";
import { deliverFromSource } from "./source-deliver.ts";
import { observeHarness } from "./observe.ts";
import { createTicketSpans } from "./telemetry.ts";
import { createTicketTasks } from "./ticket-task.ts";
import { allTicketsIn } from "./ticket-lookup.ts";
import { closeWatchdogs, closeWithWatchdogs, startWatchdogs } from "./watchdogs.ts";
import { builtinExecutorExtensions, createBuiltinExecutor } from "./builtin-executor.ts";
import { checkExecutorOptions, createExecutorSet } from "./executors.ts";
import type { TicketInput } from "./ticket-types.ts";
import { createCoreExtensions } from "./tools.ts";
import { read } from "./read.ts";
import { CompactionIndexDoc, JobIndexDoc } from "./docs.ts";
import { createApi, type WorkBarrier } from "./core-api.ts";
import { createProviderGate, gatedModels, isProviderGate, type ProviderGate } from "./provider-limit.ts";
import { announceProviderLimit } from "./provider-notice.ts";

export type { BuiltinExecutorOptions, ExecutorEntryOptions, LiveSettings, PivotCore, PivotCoreOptions, RunningPivot } from "./options.ts";

type Shared = { current?: Runtime; table?: PivotExtensionTable };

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
          extension: createBuiltinExecutor(
            {
              ...options.builtinExecutor,
              get maxTurns() {
                return options.builtinExecutor?.maxTurns;
              },
            },
            { jobRunning: (ticketId) => ticketJobRunning(currentRuntime(), ticketId) },
          ),
          extensions: builtinExecutorExtensions(currentRuntime),
        }
      : undefined;

  const tasks = { ...createTicketTasks(currentRuntime), Job: createJobTask(currentRuntime) };
  const extensions = createCoreExtensions(currentRuntime, tasks);
  const mainExtension = mainExtensionOf(extensions.main, currentRuntime, options);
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

  // The model registry as it stands now: `options.models` is a thunk while the host may still swap the set (reconfigure).
  const modelsOf = () => (typeof options.models === "function" ? options.models() : options.models);

  // Writes the Main Session's model and thinking level only when they differ from the stored ones, so a no-op writes nothing.
  async function applyMainSettings(root: Runtime["root"]): Promise<void> {
    const stored = await root.agent(CTX);
    const thinkingLevel = options.thinkingLevel ?? "medium";
    // Compare with Durable's stored shape, which omits undefined properties, even in model overrides. It is written for
    // Main's model, so a live change of that model moves it too, and a window-relative start is resolved for the window
    // that model has now.
    const compaction = mainCompactionOf(options.compaction, options.mainModel, contextWindowOf(modelsOf(), options.mainModel));
    const policy = compaction === undefined ? undefined : copyJson(compaction, { omitUndefinedProperties: true });
    const change = {
      ...(sameModel(stored.model, options.mainModel) ? {} : { model: options.mainModel }),
      ...(stored.thinkingLevel === thinkingLevel ? {} : { thinkingLevel }),
      ...(isDeepStrictEqual(stored.compaction, policy) ? {} : { compaction: compaction ?? null }),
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
    const { extensions: storedExtensions } = await root.agent(CTX);
    const bundleNames = mainBundle.map((extension) => extension.name);
    if (Array.isArray(storedExtensions) && storedExtensions.join("\u0000") !== bundleNames.join("\u0000")) {
      await root.configure({ extensions: mainBundle }, CTX);
    }
    await applyMainSettings(root);
  }

  async function reconfigure(live: LiveSettings): Promise<void> {
    if (live.maxTurns != null && (!Number.isInteger(live.maxTurns) || live.maxTurns < 1)) {
      throw new RangeError("maxTurns must be an integer of 1 or more");
    }
    if (live.mainModel) options.mainModel = live.mainModel;
    if (live.executorModel) options.executorModel = live.executorModel;
    if (live.thinkingLevel) options.thinkingLevel = live.thinkingLevel;
    if (live.executorThinkingLevel) options.executorThinkingLevel = live.executorThinkingLevel;
    if (live.maxTurns !== undefined && options.builtinExecutor) options.builtinExecutor = { ...options.builtinExecutor, maxTurns: live.maxTurns ?? undefined };
    // Read at each admission a person starts (receive.ts, deliver.ts), so a reload reaches the next message they send.
    if (live.inputMode !== undefined) options.inputMode = live.inputMode;
    // ticket-task.ts reads `options.executorPromptSuffix` at each Assignment, so this reaches Tickets that start later.
    if (live.mainPromptSuffix !== undefined) options.mainPromptSuffix = live.mainPromptSuffix;
    if (live.executorPromptSuffix !== undefined) options.executorPromptSuffix = live.executorPromptSuffix;
    const running = shared.current;
    if (running) {
      await applyMainSettings(running.root);
      if (live.mainPromptSuffix !== undefined) await applyMainPrompt(running.root);
    }
  }

  async function open(input: { storage: Storage; registry: RegistryReader; standby?: boolean }): Promise<RunningPivot> {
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
    await migrateLatchWaits(input.storage);
    // A Ticket read goes through its own record now, so a store written before that record existed needs one per Ticket.
    await migrateTicketRecords(input.storage);
    const telemetry = options.telemetry ?? NOOP_TELEMETRY_CONTEXT;
    // One backoff per provider for every request of this open (#543). The notice it calls reaches the person through
    // the runtime (Console Main and the messenger), which is built after the Harness opens, so the callback reads the
    // variable then.
    let gateRuntime: Runtime | undefined;
    // A host keeps the prompt cache warm (#545) and built the gate around its own models already; it hands the instance
    // over, and the core adds only the notice listener below.
    const hostGate = isProviderGate(options.providerGateInstance) ? options.providerGateInstance : undefined;
    const providerGate: ProviderGate = hostGate ?? createProviderGate({
      ...(options.providerGate === undefined ? {} : { timings: options.providerGate }),
    });
    providerGate.setNotice((notice) => {
      const runtime = gateRuntime;
      if (runtime === undefined) return;
      void announceProviderLimit(runtime, notice).catch((error: unknown) => runtime.reportExtension(error));
    });
    const harness = await Harness.open(
      input.storage,
      {
        models: hostGate === undefined ? gatedModels(options.models, providerGate) : options.models,
        registry: input.registry,
        telemetry,
        now,
        ...(options.env ? { env: options.env } : {}),
        ...(options.onReport ? { onReport: options.onReport } : {}),
        settings: composeHarnessSettings({
          core: commonPolicy(modelsOf),
          host: options.restartLimit === undefined ? {} : { restartLimit: options.restartLimit },
        }),
      },
      CTX,
    );
    // The Inbox's deploy-time sweep, before Main exists so no run sees a half-marked list.
    await migrateTicketNumbers(harness);
    await migrateInboxMarks(harness, now());
    const mainPrompt = mainPromptText();
    const root = await harness.root(CTX, {
      agent: {
        model: options.mainModel,
        thinkingLevel: options.thinkingLevel ?? "medium",
        extensions: mainBundle,
        instructions: mainPrompt,
        ...(options.mainWorkDir === undefined ? {} : { cwd: options.mainWorkDir }),
        ...(options.compaction === undefined ? {} : { compaction: mainCompactionOf(options.compaction, options.mainModel, contextWindowOf(modelsOf(), options.mainModel)) }),
      },
    });
    await reconcileRoot(root, mainBundle);

    // The investigation records (#695): every commit from here on is observed, and the profile decides whether a record
    // may carry a short content sample.
    const pending = await harness.snapshot(InboxDoc, root.id, CTX);
    const observations = observeHarness(harness, telemetry, options.observationProfile ?? "prod", now, pending?.items.map((item) => item.id) ?? []);

    const flags = { closing: false, ended: false };
    const tails = new Map<string, Promise<void>>();
    const conversationTickets = new Map<number, string>();

    const runtime: Runtime = {
      harness,
      root,
      get replyPolicy() {
        if (!options.mainExtensions?.includes(REPLY_POLICY_NAME)) return undefined;
        const agent: AgentAPI["durable"] | undefined = input.registry.snapshot().extension(REPLY_POLICY_NAME);
        return agent?.replyPolicy;
      },
      options,
      timeZone: options.timeZone ?? DEFAULT_TIME_ZONE,
      now,
      telemetry,
      observations,
      spans: createTicketSpans(telemetry),
      ticketTask: tasks.Ticket,
      openingTask: tasks.Opening,
      failpoint: createFailpoint(options.testHooks),
      get api() {
        return continuation;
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
      publish(event) {
        for (const listener of observers) {
          try {
            listener(event);
          } catch (error) {
            this.reportExtension(error);
          }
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
    gateRuntime = runtime;
    const work: WorkBarrier = { state: "standby", count: 0, revision: 0 };
    const { api, continuation, guarded, admit } = createApi(runtime, flags, harness, work);

    async function pendingWork() {
      const tickets = await read(runtime, { kind: "tickets", where: { status: ["working"] }, limit: 25 });
      const jobs = await harness.snapshot(JobIndexDoc, CTX);
      const compactions = await harness.snapshot(CompactionIndexDoc, CTX);
      const graph = await harness.watchTaskGraph(CTX);
      // A Ticket sleeping on settle can survive a restart. Its turns have their own tasks.
      const tasks = Object.values(graph.value.tasks).filter(({ kind, state }) =>
        !(kind === "pivot.ticket" && state.status === "sleeping" && state.phase === "settle"));
      await graph.stop();
      return { tickets: tickets.items.length, jobs: jobs?.running.length ?? 0, compactions: compactions?.pending.length ?? 0,
        tasks: tasks.length, calls: work.count, writes: tails.size, sources: handles.filter((handle) => handle.pending).length };
    }

    async function drain(signal: AbortSignal, mode?: "handover"): Promise<void> {
      if (work.state !== "open") throw new CoreError("unavailable", "Pivot is not open");
      work.state = "draining";
      while (work.state === "draining") {
        signal.throwIfAborted();
        if (flags.ended || flags.closing) throw new CoreError("unavailable", "Pivot is closing");
        if (!work.count && !tails.size) {
          const revision = work.revision;
          // A fresh owner resumes Durable tasks. In-place reloads still need a fully idle runtime.
          const active = mode === "handover" ? handles.some((handle) => handle.pending) : Object.values(await pendingWork()).some(Boolean);
          signal.throwIfAborted();
          if (!active && !work.count && !tails.size && revision === work.revision && work.state === "draining") {
            work.state = "sealed";
            return;
          }
        }
        await delay(50, undefined, { signal });
      }
      throw new CoreError("unavailable", "Drain cancelled");
    }

    shared.current = runtime;
    const observers = new Set<(event: Activity) => void>();
    const handles: ExtensionHandle[] = [];
    let closeError: unknown;
    const stopHandles = async (reloading = false): Promise<void> => {
      for (const handle of handles.splice(0)) {
        try {
          await handle.stop();
        } catch (error) {
          if (reloading || work.state === "sealed") closeError ??= error || new Error("Source cleanup failed");
        }
      }
      if (reloading && closeError) throw closeError;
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
      observations.detach();
      await stopSweeper();
      await stopExtensions();
      await runtime.spans.closeAll();
      if (shared.current === runtime) shared.current = undefined;
      return end.kind === "closed" ? ({ kind: "closed" } as const) : ({ kind: "failed", error: end.error } as const);
    });

    // During a sealed reload only the starting source may read its store and seed cursors.
    const contextFor = (name: string, access: typeof guarded): SourceContext => ({
      observe(listener) {
        observers.add(listener);
        return () => observers.delete(listener);
      },
      scheduled: (id, ticketId) => runtime.publish({ version: 1, kind: "scheduled", id: JSON.stringify([name, id]), ...(ticketId ? { ticketId } : {}) }),
      core: {
        report: async (request: Parameters<S4Core["report"]>[0]): Promise<void> => {
          await api.report(request);
        },
      },
      cursors: {
        list: (source, watched) =>
          access(async () => {
            if (source.entry !== name) throw new CoreError("invalid_input", `cursors: the source ${source.entry} is not the entry ${name}`);
            return (await listCursors(runtime, source, watched)).map((cursor) => ({ threadKey: makeThreadKey(cursor.threadKey), after: cursor.after }));
          }),
        seed: (source, threadKey, after) =>
          access(async () => {
            if (source.entry !== name) throw new CoreError("invalid_input", `cursors: the source ${source.entry} is not the entry ${name}`);
            await seedCursor(runtime, source, threadKey, after);
          }),
      },
      // The entry is this context's own name, never an argument: an extension cannot name another entry's store.
      store: {
        read: (key) => access(() => readExtensionState(runtime, name as EntryId, key)),
        commit: (key, update) => access(() => commitExtensionState(runtime, name as EntryId, key, update)),
      },
      deliver: (ticketId, trigger) => admit(() => deliverFromSource(runtime, name as EntryId, ticketId, trigger)),
    });

    // Starts each configured messenger from the extension table as it is now: at open, and again after an extension reload.
    async function startMessengers(): Promise<void> {
      for (const name of options.messengers) {
        const trigger = runtime.trigger(name);
        if (!trigger) continue;
        let starting = work.state === "sealed";
        try {
          const handle = await trigger.start(async (trigger: Trigger) => {
            await api.receive(trigger);
          }, contextFor(name, (body) => guarded(body, starting)));
          if (handle) handles.push(handle);
        } finally {
          starting = false;
        }
      }
    }

    options.testHooks?.onOpen?.(createProbe(runtime));
    async function start(): Promise<void> {
      // Recovery owns periods already in settle. Start phases resumed below own their own handoff.
      const recoveryRecords = await harness.commit((tx) => allTicketsIn(tx), CTX);
      work.state = "open";
      harness.resume();
      await runtime.failpoint("recovery.before-assignments");
      await recoverAssignments(runtime, recoveryRecords.map((snapshot) => snapshot.record));
      await runtime.failpoint("recovery.after-assignments");
      await settleDecisionReplies(runtime);
      await recoverCompactions(runtime);
      // P6: before any Trigger can start new work, kill a pane the dead generation left alive.
      await reconcileExecutors(runtime, runtime.reportExtension);
      await startMessengers();
      sweeper = startOutboxSweeper(runtime);
      await noticeFaulted(runtime);
      watchdogs = watchdogsFrom(options.watchdogs ?? []);
    }
    let activation: Promise<void> | undefined;
    const activate = () => (activation ??= start());
    const watchdogsFrom = (factories: readonly WatchdogFactory[]) => startWatchdogs({ core: api, closed: ended, factories, onError: options.onWatchdogError ?? runtime.reportExtension });
    let watchdogs = watchdogsFrom([]);
    try {
      if (!input.standby) await activate();
    } catch (error) {
      await stopSweeper();
      await stopExtensions();
      await harness.close(CTX);
      await ended;
      throw error;
    }

    // The Watchdogs stop on `ended` and `closed` waits for that stop, so neither waits on the other. It reads `watchdogs` after flags.ended is set, when a reload no longer replaces it.
    const closed = closeWithWatchdogs(ended, () => watchdogs);

    // Reloads run one at a time; close waits for the one in flight, so no handle it starts outlives the session.
    let restarting: Promise<void> = Promise.resolve();
    const restartSources: RunningPivot["restartSources"] = (input = {}) => {
      const run = restarting.then(async () => {
        if (flags.closing || flags.ended) throw new CoreError("unavailable", "Pivot is closing");
        await watchdogs.stop();
        await stopHandles(true);
        await input.install?.();
        await startMessengers();
        // The session ended while they started: its own stop has already run, so stop what this reload started.
        if (flags.ended) {
          await stopHandles();
          throw new CoreError("unavailable", "Pivot closed during the reload");
        }
        if (input.watchdogs) options.watchdogs = input.watchdogs;
        watchdogs = watchdogsFrom(options.watchdogs ?? []);
        if (input.install) await watchdogs.ready();
      });
      restarting = run.catch(() => undefined);
      return run;
    };

    let closing: Promise<void> | undefined;
    return {
      core: api,
      activate,
      pendingWork,
      drain,
      withExtension: (call) => admit(() => call(continuation)),
      resume() {
        if (work.state === "draining" || work.state === "sealed") work.state = "open";
      },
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
            if (!flags.ended || work.state === "sealed") throw error;
          }
          await closeWatchdogs(closed, watchdogs);
          const end = await closed;
          if (work.state === "sealed" && end.kind === "failed") throw end.error;
          if (closeError) throw closeError;
        })();
        return closing;
      },
    };
  }

  return { facet, open, reconfigure };
}
