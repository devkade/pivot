import type { ExecutorContext } from "../context.ts";
import type { ExecutorConversation, RunOutcome } from "../executor.ts";
import type { ExecutorExtension } from "../extension.ts";
import type { Assignment, ReportState } from "../report.ts";
import type { ExecutorContractAdapter } from "./executor-contract.ts";

export interface ReportDraft {
  readonly state: ReportState;
  readonly text: string;
  readonly evidence?: string;
  readonly question?: string;
  readonly blocking?: boolean;
  readonly withdraw?: readonly string[];
}

export interface ScriptOptions {
  // The run waits for this before it reports: lets a test act while the Executor is still "working".
  readonly gate?: Promise<void>;
}

export interface FakeExecutor extends ExecutorExtension {
  // Queues one run for the Ticket: the next `start` or `deliver` for it reports these drafts in order.
  script(ticketId: string, reports: readonly ReportDraft[], options?: ScriptOptions): void;
  // Resolves when every started run has reported everything or was stopped.
  settle(): Promise<void>;
  readonly started: readonly Assignment[];
  readonly delivered: readonly { readonly ticketId: string; readonly input: string; readonly key: string }[];
  readonly stopCalls: readonly string[];
  readonly reportFailures: readonly unknown[];
  // A new extension object over the same backing runs, as after a reopen: it knows which Assignments already run there.
  restart(): FakeExecutor;
}

interface ScriptedRun {
  readonly reports: readonly ReportDraft[];
  readonly gate?: Promise<void>;
}

// A profile-less (external) Executor: the core makes it no conversation, it reports itself.
export function createFakeExecutor(options: { readonly name?: string; readonly description?: string } = {}): FakeExecutor {
  return buildExecutor(options.name ?? "fake-executor", options.description ?? "A scripted external executor for tests.", newBacking());
}

// Where the fake's runs live: shared by every extension object built over it, like the conversation a Durable Executor
// re-attaches to.
function newBacking() {
  return {
    scripts: new Map<string, ScriptedRun[]>(),
    startedKeys: new Set<string>(),
    deliveredKeys: new Set<string>(),
    stopped: new Set<string>(),
    running: new Set<Promise<void>>(),
    started: [] as Assignment[],
    delivered: [] as { ticketId: string; input: string; key: string }[],
    stopCalls: [] as string[],
    reportFailures: [] as unknown[],
  };
}

function buildExecutor(name: string, description: string, backing: ReturnType<typeof newBacking>): FakeExecutor {
  const { scripts, startedKeys, deliveredKeys, stopped, running, started, delivered, stopCalls, reportFailures } = backing;

  function runNext(ticketId: string, context: ExecutorContext): void {
    const next = scripts.get(ticketId)?.shift();
    if (!next) return;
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
    void run.finally(() => running.delete(run));
  }

  return {
    kind: "executor",
    name,
    description,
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
      delivered.push({ ticketId, input, key: delivery.key });
      runNext(ticketId, context);
    },

    async stop(ticketId) {
      stopCalls.push(ticketId);
      stopped.add(ticketId);
    },

    restart() {
      return buildExecutor(name, description, backing);
    },
  };
}

export function createFakeExecutorAdapter(): ExecutorContractAdapter {
  const fake = createFakeExecutor();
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

// `whenBusy` is present only when the caller passed it.
export interface FakeSubmission {
  readonly input: string;
  readonly submissionKey: string;
  readonly whenBusy?: "steer" | "followUp";
}

// A conversation handle for tests of an Executor extension that drives the core's conversation (the Durable Executor).
// `run` plays the session: it gets each input and answers like the model would. A repeated `submissionKey` returns the
// original run without calling `run` again, as the core does.
export function createFakeExecutorConversation(
  run: (input: string, submissionKey: string) => Promise<RunOutcome>,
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
  };
}
