import { configure, defineTask } from "@earendil-works/pi-durable";
import type { AgentChange, ConversationId, RegistrySnapshot, TaskId } from "@earendil-works/pi-durable";
import type { Assignment, ExecutorAgentProfile } from "@pivot/plugin-sdk";
import { TicketStateDoc } from "./docs.ts";
import { executorContextFor } from "./executor-context.ts";
import { report } from "./report.ts";
import type { Runtime, TicketTask } from "./runtime-context.ts";
import type { TicketCheckpoint, TicketInput, TicketResult } from "./ticket-types.ts";

const LATCH_SLEEP_MS = 7 * 24 * 3600_000;

function agentChangeFor(runtime: Runtime, registry: RegistrySnapshot, profile: ExecutorAgentProfile): AgentChange {
  const extensions = ["pivot.core.executor", ...profile.extensions].map((name) => {
    const extension = registry.extension(name);
    if (!extension) throw new Error(`Executor extension "${name}" is not installed`);
    return extension;
  });
  return {
    model: runtime.options.executorModel,
    thinkingLevel: runtime.options.thinkingLevel ?? "medium",
    extensions,
    instructions: profile.instructions,
    cwd: profile.workDir,
    ...(profile.maxTurns === undefined ? {} : { maxTurns: profile.maxTurns }),
  };
}

export function createTicketTasks(runtimeOf: () => Runtime) {
  const Latch = defineTask<null, { phase: "wait" }, null>({
    name: "pivot.latch",
    version: 1,
    initial: () => ({ phase: "wait" }),
    phases: {
      wait: (_task, rt, context) => rt.sleepUntil(rt.now() + LATCH_SLEEP_MS, { phase: "wait" }, context),
    },
    abort: (_task, rt, context) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });

  const Ticket: TicketTask = defineTask<TicketInput, TicketCheckpoint, TicketResult>({
    name: "pivot.ticket",
    version: 1,
    initial: () => ({ phase: "start" }),
    phases: {
      start: async (task, rt, context) => {
        const runtime = runtimeOf();
        const input = task.input;
        const plugin = runtime.executor();
        const assignment: Assignment = { ticketId: input.ticketId, reason: "start", brief: input.brief };
        const profile = plugin.agentProfile?.(assignment);
        const made: { lane?: ConversationId; latch?: TaskId } = {};

        await rt.commit(async (tx) => {
          if (profile) {
            const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: task.id } });
            made.lane = conversation.id;
            await configure(tx, conversation.id, agentChangeFor(runtime, rt.registry, profile));
          }
          const latch = await tx.createTask(Latch, null, { ownership: { kind: "task", taskId: task.id } });
          made.latch = latch;
          (await tx.doc(TicketStateDoc, task.id)).assignments = 1;
          return {
            status: "waiting",
            on: [latch],
            policy: "allSettled",
            checkpoint: { phase: "settle", lane: made.lane ?? null, latch },
          };
        }, context);

        runtime.spans.open(input.ticketId, { ticketId: input.ticketId, startThread: input.startThread });
        try {
          await plugin.start(assignment, executorContextFor(runtime, input, made.lane));
        } catch (error) {
          rt.report(error, { kind: "extension" });
          await report(runtime, {
            ticketId: input.ticketId,
            state: "failed",
            text: `The Executor could not start the Assignment: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      },

      settle: async (task, rt, context) => {
        const runtime = runtimeOf();
        const lane = task.state.checkpoint.lane as ConversationId | null;
        if (lane !== null) await (await rt.conversation(lane, context))?.waitForIdle(context);

        let completed = false;
        await rt.commit(async (tx) => {
          const state = await tx.doc(TicketStateDoc, task.id);
          if (lane !== null) await configure(tx, lane, { model: null });
          const result = state.result;
          if (result === null) return { status: "terminal", outcome: { status: "aborted", reason: "the latch settled without a result" } };
          completed = true;
          return {
            status: "terminal",
            outcome: {
              status: "completed",
              result: { state: "ready", text: result.text, evidence: result.evidence, endedAt: runtime.now(), assignments: state.assignments },
            },
          };
        }, context);
        await runtime.spans.close(task.input.ticketId, completed ? "completed" : "aborted");
      },
    },
    abort: async (task, rt, context) => {
      await rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
      await runtimeOf().spans.close(task.input.ticketId, "aborted");
    },
  });

  return { Ticket, Latch };
}
