import type { ExecutorContext } from "../context.ts";
import type { ExecutorConversation, RunOutcome } from "../executor.ts";
import type { ExecutorPlugin } from "../plugin.ts";
import type { Assignment, ReportState } from "../report.ts";
import type { ExecutorContractAdapter } from "./executor-contract.ts";

export interface ReportDraft {
  readonly state: ReportState;
  readonly text: string;
  readonly evidence?: string;
}

export interface ScriptOptions {
  // The run waits for this before it reports: lets a test act while the Executor is still "working".
  readonly gate?: Promise<void>;
}

export interface FakeExecutor extends ExecutorPlugin {
  // Queues one run for the Ticket: the next `start` or `deliver` for it reports these drafts in order.
  script(ticketId: string, reports: readonly ReportDraft[], options?: ScriptOptions): void;
  // Resolves when every started run has reported everything or was stopped.
  settle(): Promise<void>;
  readonly started: readonly Assignment[];
  readonly delivered: readonly { readonly ticketId: string; readonly input: string }[];
  readonly stopCalls: readonly string[];
  readonly reportFailures: readonly unknown[];
}

interface ScriptedRun {
  readonly reports: readonly ReportDraft[];
  readonly gate?: Promise<void>;
}

export function createFakeExecutor(options: { readonly name?: string } = {}): FakeExecutor {
  const scripts = new Map<string, ScriptedRun[]>();
  const startedKeys = new Set<string>();
  const stopped = new Set<string>();
  const running = new Set<Promise<void>>();
  const started: Assignment[] = [];
  const delivered: { ticketId: string; input: string }[] = [];
  const stopCalls: string[] = [];
  const reportFailures: unknown[] = [];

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
    name: options.name ?? "fake-executor",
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
      const key = `${assignment.ticketId}:${assignment.reason}:${assignment.brief}`;
      if (startedKeys.has(key)) return;
      startedKeys.add(key);
      started.push(assignment);
      stopped.delete(assignment.ticketId);
      runNext(assignment.ticketId, context);
    },

    async deliver(ticketId, input, context) {
      delivered.push({ ticketId, input });
      runNext(ticketId, context);
    },

    async stop(ticketId) {
      stopCalls.push(ticketId);
      stopped.add(ticketId);
    },
  };
}

export function createFakeExecutorAdapter(): ExecutorContractAdapter {
  const fake = createFakeExecutor();
  return {
    plugin: fake,
    driver: {
      script: (ticketId, reports, scriptOptions) => fake.script(ticketId, reports, scriptOptions),
      settle: () => fake.settle(),
    },
  };
}

// A conversation handle for tests of an Executor plugin that drives the core's conversation (the Durable Executor).
// `run` plays the session: it gets each input and answers like the model would. A repeated `submissionKey` returns the
// original run without calling `run` again, as the core does.
export function createFakeExecutorConversation(
  run: (input: string, submissionKey: string) => Promise<RunOutcome>,
): ExecutorConversation & { readonly submissions: readonly { readonly input: string; readonly submissionKey: string }[] } {
  const submissions: { input: string; submissionKey: string }[] = [];
  const runs = new Map<string, { readonly outcome: Promise<RunOutcome> }>();
  return {
    get submissions() {
      return submissions;
    },
    async submit(input, submissionKey) {
      const existing = runs.get(submissionKey);
      if (existing) return existing;
      submissions.push({ input, submissionKey });
      const created = { outcome: run(input, submissionKey) };
      runs.set(submissionKey, created);
      return created;
    },
  };
}
