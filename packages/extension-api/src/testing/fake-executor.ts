import type { ExecutorContext } from "../context.ts";
import { checkEvidence, inputText, type ExecutorInput, type Claim, type ClaimStore, type ExecutorConversation, type RunOutcome } from "../executor.ts";
import type { ExecutorAPI } from "../extension.ts";
import type { Assignment } from "../report.ts";
import type { ExecutorContractAdapter, ReportDraft, ScriptOptions } from "./executor-adapter.ts";

// In-memory `<workDir>/claim.json`: one claim per assignment number, validated the same way the real file-backed store
// does, so a test can tell a broken `put` from a broken adapter.
export function createMemoryClaimStore(): ClaimStore & { readonly claims: readonly Claim[] } {
  const claims: Claim[] = [];
  return {
    get claims() {
      return claims;
    },
    async read(assignment) {
      return [...claims].reverse().find((claim) => claim.assignment === assignment);
    },
    async put(claim) {
      checkEvidence(claim.evidence);
      claims.push(claim);
    },
  };
}

export interface FakeExecutor extends ExecutorAPI {
  // Queues one run for the Ticket: the next `start` or `deliver` for it reports these drafts in order.
  script(ticketId: string, reports: readonly ReportDraft[], options?: ScriptOptions): void;
  // Resolves when every started run has reported everything or was stopped.
  settle(): Promise<void>;
  readonly started: readonly Assignment[];
  readonly delivered: readonly { readonly ticketId: string; readonly input: ExecutorInput; readonly key: string; readonly whenBusy?: "steer" | "followUp" }[];
  readonly stopCalls: readonly string[];
  readonly reportFailures: readonly unknown[];
  // A new extension object over the same backing runs, as after a reopen: it knows which Assignments already run there.
  restart(): FakeExecutor;
}

interface ScriptedRun {
  readonly reports: readonly ReportDraft[];
  readonly gate?: Promise<void>;
}

function enqueueRun(pending: Map<string, ExecutorContext[]>, ticketId: string, context: ExecutorContext): void {
  const queue = pending.get(ticketId);
  if (queue) queue.push(context);
  else pending.set(ticketId, [context]);
}

function dequeueRun(pending: Map<string, ExecutorContext[]>, ticketId: string): ExecutorContext | undefined {
  const queue = pending.get(ticketId);
  if (!queue) return;
  const context = queue.shift();
  if (queue.length === 0) pending.delete(ticketId);
  return context;
}

// A profile-less (external) Executor: the core makes it no conversation, it reports itself.
export function createFakeExecutor(options: { readonly name?: string; readonly description?: string; readonly maxSessions?: number } = {}): FakeExecutor {
  // No limit unless a test asks for one: a fake that quietly refused its fifth Ticket would make every test that opens
  // several Tickets wait for a start that never comes.
  return buildExecutor(options.name ?? "fake-executor", options.description ?? "A scripted external executor for tests.", options.maxSessions ?? Number.POSITIVE_INFINITY, newBacking());
}

// Where the fake's runs live: shared by every extension object built over it, like the conversation a Durable Executor
// re-attaches to.
function newBacking() {
  return {
    scripts: new Map<string, ScriptedRun[]>(),
    startedKeys: new Set<string>(),
    deliveredKeys: new Set<string>(),
    busy: new Set<string>(),
    pending: new Map<string, ExecutorContext[]>(),
    stopped: new Set<string>(),
    running: new Set<Promise<void>>(),
    started: [] as Assignment[],
    delivered: [] as { ticketId: string; input: ExecutorInput; key: string; whenBusy?: "steer" | "followUp" }[],
    stopCalls: [] as string[],
    reportFailures: [] as unknown[],
  };
}

function buildExecutor(name: string, description: string, maxSessions: number, backing: ReturnType<typeof newBacking>): FakeExecutor {
  const { scripts, startedKeys, deliveredKeys, busy, pending, stopped, running, started, delivered, stopCalls, reportFailures } = backing;

  // A delivery never lands on top of a run that is still going: it waits, and the same key runs once, as a pane driver
  // must (P6). Only a call that arrived meanwhile picks the queued script up, so a script left over from an earlier
  // Assignment is not run by a completion.
  function runNext(ticketId: string, context: ExecutorContext): void {
    if (busy.has(ticketId)) {
      enqueueRun(pending, ticketId, context);
      return;
    }
    const next = scripts.get(ticketId)?.shift();
    if (!next) {
      pending.delete(ticketId);
      return;
    }
    busy.add(ticketId);
    const run = (async () => {
      if (next.gate) await next.gate;
      for (const draft of next.reports) {
        if (stopped.has(ticketId)) return;
        try {
          await context.core.report({ ticketId, ...draft });
        } catch (error) {
          reportFailures.push(error);
        }
      }
    })();
    running.add(run);
    void run.finally(() => {
      running.delete(run);
      busy.delete(ticketId);
      const queuedContext = dequeueRun(pending, ticketId);
      if (queuedContext) runNext(ticketId, queuedContext);
    });
  }

  return {
    kind: "executor",
    name,
    description,
    maxSessions,
    get started() {
      return started;
    },
    get delivered() {
      return delivered;
    },
    get stopCalls() {
      return stopCalls;
    },
    get reportFailures() {
      return reportFailures;
    },

    script(ticketId, reports, scriptOptions) {
      const queue = scripts.get(ticketId) ?? [];
      queue.push({ reports, gate: scriptOptions?.gate });
      scripts.set(ticketId, queue);
    },

    async settle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },

    async start(assignment, context) {
      const key = `${assignment.ticketId}:${assignment.number}`;
      if (startedKeys.has(key)) return;
      startedKeys.add(key);
      started.push(assignment);
      stopped.delete(assignment.ticketId);
      runNext(assignment.ticketId, context);
    },

    async deliver(ticketId, input, context, delivery) {
      const key = `${ticketId}:${delivery.key}`;
      if (deliveredKeys.has(key)) return;
      deliveredKeys.add(key);
      // A pane driver never joins a run that is going, so the mode is only what the core asked for, kept so a test can
      // read it: the Executor does not act on it.
      delivered.push({ ticketId, input, key: delivery.key, ...(delivery.whenBusy === undefined ? {} : { whenBusy: delivery.whenBusy }) });
      runNext(ticketId, context);
    },

    async stop(ticketId) {
      stopCalls.push(ticketId);
      stopped.add(ticketId);
    },

    restart() {
      return buildExecutor(name, description, maxSessions, backing);
    },
  };
}

export function createFakeExecutorAdapter(options: { readonly fake?: FakeExecutor } = {}): ExecutorContractAdapter {
  const fake = options.fake ?? createFakeExecutor();
  return {
    extension: fake,
    async restart() {
      return fake.restart();
    },
    driver: {
      script: (ticketId, reports, scriptOptions) => fake.script(ticketId, reports, scriptOptions),
      settle: () => fake.settle(),
    },
  };
}

// The external shape (P6): one pane per Ticket, named from the Ticket id. Like `FakeExecutor`, a pane never runs two
// scripts at once: `deliver` while a run is going queues behind it instead of starting a second run on top of it, and
// `stop` proves the pane dead so a later call sees it gone rather than silently alive. A "ready" draft with `evidence`
// also writes a claim, the same way an external Executor's own completion check would.
export interface FakePaneDriver extends ExecutorAPI {
  script(ticketId: string, reports: readonly ReportDraft[], options?: ScriptOptions): void;
  settle(): Promise<void>;
  isPaneAlive(ticketId: string): boolean;
  reconcile(context: { readonly openTickets: readonly string[]; workDirOf(ticketId: string): string }): Promise<void>;
  readonly started: readonly Assignment[];
  readonly stopCalls: readonly string[];
  readonly reconciledAway: readonly string[];
  restart(): FakePaneDriver;
}

function newPaneBacking() {
  return {
    scripts: new Map<string, ScriptedRun[]>(),
    startedKeys: new Set<string>(),
    deliveredKeys: new Set<string>(),
    assignmentNumbers: new Map<string, number>(),
    paneAlive: new Set<string>(),
    busy: new Set<string>(),
    pending: new Map<string, ExecutorContext[]>(),
    running: new Set<Promise<void>>(),
    started: [] as Assignment[],
    stopCalls: [] as string[],
    reconciledAway: [] as string[],
  };
}

function buildPaneDriver(name: string, description: string, maxSessions: number, backing: ReturnType<typeof newPaneBacking>): FakePaneDriver {
  const { scripts, startedKeys, deliveredKeys, assignmentNumbers, paneAlive, busy, pending, running, started, stopCalls, reconciledAway } = backing;

  // Never starts a second run on a pane that is still busy: the queued script waits for `run.finally` to call this
  // again, so what was already going finishes untouched before the next one starts.
  function runNext(ticketId: string, context: ExecutorContext): void {
    if (busy.has(ticketId)) {
      enqueueRun(pending, ticketId, context);
      return;
    }
    const next = scripts.get(ticketId)?.shift();
    if (!next) {
      pending.delete(ticketId);
      return;
    }
    busy.add(ticketId);
    const run = (async () => {
      if (next.gate) await next.gate;
      for (const draft of next.reports) {
        if (!paneAlive.has(ticketId)) return; // stop proved the pane dead mid-run: no Report begins after that
        await context.core.report({ ticketId, ...draft });
        if (draft.state === "ready" && draft.evidence !== undefined) {
          await context.claim.put({
            assignment: assignmentNumbers.get(ticketId) ?? 1,
            evidence: { summary: draft.evidence, command: { run: "fake-pane-driver", result: draft.evidence } },
            at: Date.now(),
          });
        }
      }
    })();
    running.add(run);
    void run.finally(() => {
      running.delete(run);
      busy.delete(ticketId);
      const queuedContext = dequeueRun(pending, ticketId);
      if (queuedContext) runNext(ticketId, queuedContext);
    });
  }

  return {
    kind: "executor",
    name,
    description,
    maxSessions,
    get started() {
      return started;
    },
    get stopCalls() {
      return stopCalls;
    },
    get reconciledAway() {
      return reconciledAway;
    },

    script(ticketId, reports, scriptOptions) {
      const queue = scripts.get(ticketId) ?? [];
      queue.push({ reports, gate: scriptOptions?.gate });
      scripts.set(ticketId, queue);
    },

    async settle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },

    isPaneAlive(ticketId) {
      return paneAlive.has(ticketId);
    },

    async start(assignment, context) {
      const key = `${assignment.ticketId}:${assignment.number}`;
      assignmentNumbers.set(assignment.ticketId, assignment.number);
      if (startedKeys.has(key)) {
        // Re-attach after a restart: the pane is still there, nothing is spawned again.
        if (paneAlive.has(assignment.ticketId)) return;
        await context.core.report({ ticketId: assignment.ticketId, state: "failed", text: "the pane is gone; it cannot reattach" });
        return;
      }
      startedKeys.add(key);
      started.push(assignment);
      paneAlive.add(assignment.ticketId);
      runNext(assignment.ticketId, context);
    },

    async deliver(ticketId, _input, context, delivery) {
      const key = `${ticketId}:${delivery.key}`;
      if (deliveredKeys.has(key)) return;
      deliveredKeys.add(key);
      runNext(ticketId, context);
    },

    async stop(ticketId) {
      stopCalls.push(ticketId);
      paneAlive.delete(ticketId); // proven dead: isPaneAlive(ticketId) is now false, for good
    },

    async reconcile(context) {
      for (const ticketId of [...paneAlive]) {
        if (!context.openTickets.includes(ticketId)) {
          paneAlive.delete(ticketId);
          reconciledAway.push(ticketId);
        }
      }
    },

    restart() {
      return buildPaneDriver(name, description, maxSessions, backing);
    },
  };
}

export function createFakePaneDriver(options: { readonly name?: string; readonly description?: string; readonly maxSessions?: number } = {}): FakePaneDriver {
  return buildPaneDriver(options.name ?? "fake-pane-driver", options.description ?? "A scripted terminal-multiplexer pane for tests.", options.maxSessions ?? 4, newPaneBacking());
}

export function createFakePaneDriverAdapter(): ExecutorContractAdapter {
  const driver = createFakePaneDriver();
  return {
    extension: driver,
    async restart() {
      return driver.restart();
    },
    driver: {
      script: (ticketId, reports, scriptOptions) => driver.script(ticketId, reports, scriptOptions),
      settle: () => driver.settle(),
    },
  };
}

// `whenBusy` is present only when the caller passed it.
export interface FakeSubmission {
  readonly input: ExecutorInput;
  readonly submissionKey: string;
  readonly whenBusy?: "steer" | "followUp";
}

// A conversation handle for tests of an Executor extension that drives the core's conversation (the Durable Executor).
// `run` plays the session: it gets each input and answers like the model would. A repeated `submissionKey` returns the
// original run without calling `run` again, as the core does.
export function createFakeExecutorConversation(
  run: (input: ExecutorInput, submissionKey: string) => Promise<RunOutcome>,
): ExecutorConversation & { readonly submissions: readonly FakeSubmission[] } {
  const submissions: FakeSubmission[] = [];
  const runs = new Map<string, { readonly outcome: Promise<RunOutcome> }>();
  return {
    get submissions() {
      return submissions;
    },
    async submit(input, submissionKey, options) {
      const existing = runs.get(submissionKey);
      if (existing) return existing;
      submissions.push(options?.whenBusy === undefined ? { input, submissionKey } : { input, submissionKey, whenBusy: options.whenBusy });
      const created = { outcome: run(input, submissionKey) };
      runs.set(submissionKey, created);
      return created;
    },
    async reads(text) {
      return submissions.some((submission) => inputText(submission.input).includes(text));
    },
  };
}
