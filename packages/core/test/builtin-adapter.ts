import { createFakeExecutorConversation, createMemoryClaimStore, type ReportDraft, type ScriptOptions } from "@pivot/extension-api/testing";
import type { ExecutorAPI, ExecutorContext, ExecutorCore, RunOutcome } from "@pivot/extension-api";
import { createBuiltinExecutor, type BuiltinExecutor } from "../src/builtin-executor.ts";

function fakeContext(core: ExecutorCore, ticketId: string, conversation?: ExecutorContext["conversation"]): ExecutorContext {
  return { core, workDir: `/tmp/pivot-work/${ticketId}`, ticketId, claim: createMemoryClaimStore(), ...(conversation === undefined ? {} : { conversation }) };
}

interface Script {
  readonly reports: readonly ReportDraft[];
  readonly gate?: Promise<void>;
  // How this run ends. Default: answered, `reported` true when it sent a Report.
  readonly end?: { readonly status: "answered" | "unanswered" | "aborted"; readonly reason?: string; readonly progressed?: boolean; readonly endedAt?: number };
}

// Plays the core around the extension: one conversation per Ticket (the core hands each call the Ticket's context), each run
// takes the next scripted Reports and sends them through core.report as the model's `report` tool would. `stop` aborts
// the Ticket's conversation, as the core does before it calls extension.stop.
export function makeBuiltinAdapter() {
  // allow-comment: the self-check's backoffs are recorded instead of waited out
  const sleeps: number[] = [];
  const newExecutor = () =>
    createBuiltinExecutor({
      workRoot: "/tmp/pivot-work",
      agentHome: "/tmp/pivot-home",
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
  const executor: BuiltinExecutor = newExecutor();
  const executors: BuiltinExecutor[] = [executor];
  const scripts = new Map<string, Script[]>();
  const aborted = new Set<string>();
  const running = new Set<Promise<RunOutcome>>();
  const conversations = new Map<string, ReturnType<typeof createFakeExecutorConversation>>();
  let core: ExecutorCore | undefined;

  function conversationFor(ticketId: string) {
    let conversation = conversations.get(ticketId);
    if (!conversation) {
      conversation = createFakeExecutorConversation(async () => {
        const next = scripts.get(ticketId)?.shift();
        if (next?.gate) await next.gate;
        if (aborted.has(ticketId)) return { status: "aborted", reported: false };
        let reported = false;
        for (const draft of next?.reports ?? []) {
          if (aborted.has(ticketId)) return { status: "aborted", reported };
          await core!.report({ ticketId, ...draft });
          // As the core's ledger does: a `progress` Report is a heartbeat about the work, never a claim about how the run
          // ended, so it does not make the run reported.
          if (draft.state !== "progress") reported = true;
        }
        const end = next?.end ?? { status: "answered" as const };
        if (end.status === "answered") return { status: "answered", reported };
        const extra = { ...(end.progressed === undefined ? {} : { progressed: end.progressed }), ...(end.endedAt === undefined ? {} : { endedAt: end.endedAt }) };
        return { status: end.status, reported, ...(end.reason === undefined ? {} : { reason: end.reason }), ...extra };
      });
      const submit = conversation.submit.bind(conversation);
      conversations.set(ticketId, Object.assign(conversation, {
        async submit(input: string, key: string, options?: { readonly whenBusy?: "steer" | "followUp" }) {
          const run = await submit(input, key, options);
          running.add(run.outcome);
          void run.outcome.finally(() => running.delete(run.outcome));
          return run;
        },
      }));
    }
    return conversations.get(ticketId)!;
  }

  const contextFor = (ticketId: string, base: ExecutorContext): ExecutorContext => fakeContext(base.core, ticketId, conversationFor(ticketId));
  const wrap = (executor: BuiltinExecutor): ExecutorAPI => ({
    kind: "executor",
    name: executor.name,
    description: executor.description,
    maxSessions: executor.maxSessions,
    agentProfile: (assignment) => executor.agentProfile!(assignment),
    start: (assignment, context) => executor.start(assignment, contextFor(assignment.ticketId, context)),
    deliver: (ticketId, input, context, delivery) => executor.deliver(ticketId, input, contextFor(ticketId, context), delivery),
    async stop(ticketId, context) {
      aborted.add(ticketId);
      await executor.stop(ticketId, contextFor(ticketId, context));
    },
  });
  const extension = wrap(executor);
  return {
    extension,
    executor,
    // A new extension object over the same conversations, as after a crash: its memory is empty.
    async restart(): Promise<ExecutorAPI> {
      const next = newExecutor();
      executors.push(next);
      return wrap(next);
    },
    conversationFor,
    sleeps,
    contextFor: (c: ExecutorCore, ticketId = "t1"): ExecutorContext => {
      core = c;
      return fakeContext(c, ticketId);
    },
    driver: {
      script(ticketId: string, reports: readonly ReportDraft[], options?: ScriptOptions & { readonly end?: Script["end"] }) {
        const queue = scripts.get(ticketId) ?? [];
        queue.push({ reports, gate: options?.gate, ...(options?.end === undefined ? {} : { end: options.end }) });
        scripts.set(ticketId, queue);
      },
      async settle() {
        const idle = () => Promise.all(executors.map((e) => e.whenIdle()));
        while (running.size > 0) {
          await Promise.allSettled([...running]);
          await idle();
        }
        await idle();
      },
    },
  };
}

