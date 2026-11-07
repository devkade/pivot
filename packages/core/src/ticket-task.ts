import { configure, defineTask } from "@earendil-works/pi-durable";
import type { AgentChange, ConversationId, ModelRef, RegistrySnapshot, TaskId, Tx } from "@earendil-works/pi-durable";
import type { Assignment, ExecutorAgentProfile } from "@pivot/plugin-sdk";
import { assignmentOf, startAssignment } from "./assignment.ts";
import { driveDeliveries } from "./deliver.ts";
import { TicketStateDoc, TicketThreadsDoc, TriggerDoc, type TicketStateValue, type TriggerState } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { triggerKeyOf } from "./ids.ts";
import type { Runtime, TicketTask } from "./runtime-context.ts";
import type { TicketCheckpoint, TicketInput, TicketResult } from "./ticket-types.ts";

// Every Trigger fan-out handed this period's run: the period's own delivery ledger, plus the Trigger its
// `TicketInput.resume` carries (`deliver`'s resumed branch bakes the text into the input and writes no ledger entry at
// all, which is F4e's seed), unless a release already marked that text inert. A Trigger the Main Session routed itself
// keeps its own agency and is left out; fan-out owns none of it, and the release rule never reads it. Every read here,
// before the settle commit's first write (F3c).
async function handedTriggers(tx: Tx, input: TicketInput, state: TicketStateValue): Promise<TriggerState[]> {
  const keys = (state.deliveries ?? []).flatMap((delivery) => (delivery.key.startsWith("trigger:") ? [delivery.key.slice("trigger:".length)] : []));
  const resume = state.resumeSuppressed === true ? undefined : input.resume;
  if (resume) {
    const key = triggerKeyOf(resume.source, resume.triggerId);
    if (!keys.includes(key)) keys.push(key);
  }
  const held: TriggerState[] = [];
  for (const key of keys) {
    const trigger = await tx.doc(TriggerDoc, key, null);
    const disposition = trigger.disposition;
    if (trigger.received && disposition !== null && disposition.kind === "ticket" && disposition.ticketId === input.ticketId) held.push(trigger);
  }
  return held;
}

const LATCH_SLEEP_MS = 7 * 24 * 3600_000;
// A Ticket whose Executor is not available waits in its start phase and looks again at this interval (and after a restart).
export const EXECUTOR_RECHECK_MS = 30_000;

function agentChangeFor(runtime: Runtime, registry: RegistrySnapshot, profile: ExecutorAgentProfile, model: ModelRef): AgentChange {
  const extensions = ["pivot.core.executor", ...profile.extensions].map((name) => {
    const extension = registry.extension(name);
    if (!extension) throw new Error(`Executor extension "${name}" is not installed`);
    return extension;
  });
  return {
    model,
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
        const executor = runtime.executors.of(input);
        if (!executor) {
          await rt.sleepUntil(rt.now() + EXECUTOR_RECHECK_MS, { phase: "start" }, context);
          return;
        }
        const assignment: Assignment = assignmentOf(input);
        const profile = executor.plugin.agentProfile?.(assignment);
        const made: { lane?: ConversationId; latch?: TaskId } = {};

        await runtime.failpoint("ticket.before-start-commit");
        let refused = false;
        // Read inside the commit this phase already makes, not a separate read right before `startAssignment`: an
        // extra tick between this commit and the Executor's own `start` call breaks its conversation setup.
        let suppressResume = false;
        await rt.commit(async (tx) => {
          const state = await tx.doc(TicketStateDoc, task.id);
          // A stop decided before this commit wins: nothing is created, the lane is never unsealed (X-6).
          if (state.stopping === true) {
            refused = true;
            return { status: "terminal", outcome: { status: "aborted" } };
          }
          if (input.lane !== null) {
            made.lane = input.lane as ConversationId;
            await configure(tx, made.lane, { model: executor.model });
          } else if (profile) {
            const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: task.id } });
            made.lane = conversation.id;
            await configure(tx, conversation.id, agentChangeFor(runtime, rt.registry, profile, executor.model));
          }
          const latch = await tx.createTask(Latch, null, { ownership: { kind: "task", taskId: task.id } });
          made.latch = latch;
          state.assignments = 1;
          suppressResume = state.resumeSuppressed === true;
          return {
            status: "waiting",
            on: [latch],
            policy: "allSettled",
            checkpoint: { phase: "settle", lane: made.lane ?? null, latch },
          };
        }, context);
        if (refused) {
          await runtime.spans.close(input.ticketId, "aborted");
          return;
        }

        await runtime.failpoint("ticket.after-start-commit");
        await startAssignment(runtime, input, made.lane, (error) => rt.report(error, { kind: "extension" }), suppressResume);
        runtime.started.add(task.id);
        // A stop holds the Ticket lock and aborts this task, and an abort joins this phase: waiting for the lock past the
        // abort would be a deadlock. The drive it skips would find the Ticket stopping and do nothing.
        const driving = runtime.lock(input.ticketId, () => driveDeliveries(runtime, input.ticketId));
        const aborted = new Promise<void>((resolve) => {
          if (rt.signal.aborted) resolve();
          else rt.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        try {
          await Promise.race([driving, aborted]);
        } catch (error) {
          if (!(error instanceof CoreError)) throw error;
        }
        driving.catch(() => undefined);
      },

      settle: async (task, rt, context) => {
        const runtime = runtimeOf();
        const lane = task.state.checkpoint.lane as ConversationId | null;
        if (lane !== null) await (await rt.conversation(lane, context))?.waitForIdle(context);
        await runtime.failpoint("settle.before-seal");

        let completed = false;
        let dropped = false;
        await rt.commit(async (tx) => {
          const state = await tx.doc(TicketStateDoc, task.id);
          const result = state.result;
          // Read phase, before this commit's first write (F3c). Gated the same way the rest of fan-out is (ADR 0002):
          // off, this reads and writes nothing. A period settling without a result ends nobody's custody either.
          const sealing = result !== null && runtime.options.routing?.fanout === true;
          // F4f: the fact below is about the Executor's own Report, so only an ending that is one writes it. `retry`'s
          // switch ends the period with a `dropped` result nobody reported, and releases what the period held in that
          // same commit; marking it here would say a run answered a message it was never asked about again.
          const handed = sealing && result.switched !== true ? await handedTriggers(tx, task.input, state) : [];
          const index = sealing ? await tx.doc(TicketThreadsDoc, task.input.ticketId, null) : undefined;
          if (lane !== null) await configure(tx, lane, { model: null });
          if (result === null) return { status: "terminal", outcome: { status: "aborted", reason: "the latch settled without a result" } };
          completed = true;
          dropped = result.state === "dropped";
          // F4e: this is the terminal fact about every Trigger this period's run was handed. The Report that ends the
          // period is what the core has instead of evidence that the Executor dealt with each input, so this is where
          // the Trigger stops being anyone's to release: written once, in the same commit as the seal, so a crash that
          // loses the seal loses it too and the period is right to still be ending on retry.
          const now = runtime.now();
          for (const trigger of handed) trigger.reported ??= { ticketId: task.input.ticketId, at: now };
          // F3b's pending index (fanout only) prunes only on release (handback, a stop's stranded sweep, or
          // Recovery's faulted-period pass); a period that ends here, on its own Report, runs none of those, so
          // every key this period's own deliveries mirrored into the index would otherwise outlive it. The fact above
          // is what keeps a key the prune misses from being released (the resumed branch writes no ledger entry at
          // all); this keeps the index from growing for ever, which no record can see.
          if (index) {
            for (const delivery of state.deliveries ?? []) {
              if (!delivery.key.startsWith("trigger:")) continue;
              const position = index.pending.indexOf(delivery.key.slice("trigger:".length));
              if (position >= 0) index.pending.splice(position, 1);
            }
          }
          return {
            status: "terminal",
            outcome: {
              status: "completed",
              result: { state: result.state ?? "ready", text: result.text, evidence: result.evidence, endedAt: runtime.now(), assignments: state.assignments },
            },
          };
        }, context);
        await runtime.failpoint("settle.after-seal");
        await runtime.spans.close(task.input.ticketId, completed ? "completed" : "aborted");
        if (completed) runtime.emit({ kind: "ticket-finished", ticketId: task.input.ticketId, outcome: dropped ? "dropped" : "completed" });
      },
    },
    abort: async (task, rt, context) => {
      await rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
      await runtimeOf().spans.close(task.input.ticketId, "aborted");
    },
  });

  return { Ticket, Latch };
}
