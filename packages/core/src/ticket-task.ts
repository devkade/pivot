import { AgentDoc, configure, defineTask } from "@earendil-works/pi-durable";
import type { AgentChange, AgentState, ConversationId, ModelRef, RegistrySnapshot, TaskId } from "@earendil-works/pi-durable";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { settleKeyOf, TicketSettled } from "./settle-signal.ts";
import { CORE_EXTENSION_NAMES, type Assignment, type ExecutorAgentProfile } from "@pivot/extension-api";
import { assignmentOf, startAssignment } from "./assignment.ts";
import { driveDeliveries } from "./deliver.ts";
import { TicketRecordDoc, TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { killJobsOfTicket } from "./jobs.ts";
import { instructionsOf, placementOf, type Start } from "./place.ts";
import type { Runtime, TicketTask } from "./runtime-context.ts";
import { createOpeningTask } from "./thread-opening.ts";
import { endedAs, type Finished, type TicketCheckpoint, type TicketInput, type TicketResult } from "./ticket-types.ts";

// A Ticket whose Executor is not available waits in its start phase and looks again at this interval (and after a restart).
const EXECUTOR_RECHECK_MS = 30_000;

// The Durable extensions an Executor's profile names, in order. A name the person wrote in config but nothing registered (a
// disabled extension, a typo) is skipped with a warning: refusing here would take down every Ticket, and the missing
// capability is a state the Health board can show (B2).
function extensionsFor(registry: RegistrySnapshot, profile: ExecutorAgentProfile) {
  return [CORE_EXTENSION_NAMES.executor, ...profile.extensions].flatMap((name) => {
    const extension = registry.extension(name);
    if (extension) return [extension];
    console.warn(`pivot: Executor extension "${name}" is not installed; the Ticket runs without it`);
    return [];
  });
}

// The level this Ticket's Executor runs at: the level the person asked for on this Ticket, else the Executor's own setting
// (`executors.builtin.thinking`), else the level the settings file gives every Executor (`models.executor.thinkingLevel`),
// else the shared one Main runs at.
function thinkingLevelOf(runtime: Runtime, profile: ExecutorAgentProfile, input: TicketInput): ModelThinkingLevel {
  return input.thinkingLevel ?? profile.thinkingLevel ?? runtime.options.executorThinkingLevel ?? runtime.options.thinkingLevel ?? "medium";
}

// What differs from Main's agent. Durable made the conversation a copy of it (it is owned by a Ticket task on Main), so the
// model and the thinking level are written only when they are not the ones Main has; the extensions, the prompt, the
// directory and the turn limit are the Executor's own. Main's compaction override is the one Main value that must not
// reach an Executor, which follows the Harness's common policy: nothing in Durable scopes a conversation's override to
// Main alone, so the copy is cleared.
function agentChangeFor(runtime: Runtime, registry: RegistrySnapshot, profile: ExecutorAgentProfile, model: ModelRef, input: TicketInput, start: Start, main: AgentState): AgentChange {
  const thinkingLevel = thinkingLevelOf(runtime, profile, input);
  return {
    ...(main.model?.provider === model.provider && main.model.modelId === model.modelId ? {} : { model }),
    ...(main.thinkingLevel === thinkingLevel ? {} : { thinkingLevel }),
    compaction: null,
    extensions: extensionsFor(registry, profile),
    // Every Executor with an agentProfile gets its Ticket's own directory named here, then the host's suffix: the one
    // place the core applies both. `instructions` is Durable's field on the agent document, not Pivot's name for this text.
    // A workspace adds its line after the directory's and the repository's context files after the host's suffix, the way
    // a project's rules sit below the instance's.
    instructions: instructionsOf(runtime, profile, start),
    cwd: start.cwd,
    ...(profile.maxTurns === undefined ? {} : { maxTurns: profile.maxTurns }),
  };
}

// Durable keeps the extensions a conversation was created with; a resumed period re-selects them from the current
// profile, as Main's root does its bundle on every open, so an agent entry whose scope changed since reaches it. Only
// the extensions: instructions, workDir, thinking level and maxTurns stay as the conversation was created.
function resumeChangeFor(registry: RegistrySnapshot, profile: ExecutorAgentProfile | undefined, model: ModelRef): AgentChange {
  return profile ? { model, extensions: extensionsFor(registry, profile) } : { model };
}

export function createTicketTasks(runtimeOf: () => Runtime) {
  const Ticket: TicketTask = defineTask<TicketInput, TicketCheckpoint, TicketResult>({
    name: "pivot.ticket",
    version: 1,
    initial: () => ({ phase: "start" }),
    phases: {
      start: async (task, rt, context) => {
        const runtime = runtimeOf();
        const input = task.input;
        if (input.openingTask !== undefined) {
          const opening = await rt.waitForTask(input.openingTask as TaskId, context);
          if (opening.state.outcome?.status !== "completed") {
            await rt.commit(() => ({ status: "terminal", outcome: { status: "failed", error: { message: "The Ticket thread could not be opened" } } }), context);
            await runtime.spans.close(input.ticketId, "aborted");
            runtime.emit({ kind: "ticket-finished", ticketId: input.ticketId, outcome: "failed" });
            return;
          }
        }
        const executor = runtime.executors.of(input);
        if (!executor) {
          await rt.sleepUntil(rt.now() + EXECUTOR_RECHECK_MS, { phase: "start" }, context);
          return;
        }
        const assignment: Assignment = assignmentOf(input);
        const profile = executor.extension.agentProfile?.(assignment);
        const made: { lane?: ConversationId } = {};
        const place = profile ? await placementOf(runtime, input, input.lane as ConversationId | null, profile, rt.signal) : undefined;

        await runtime.failpoint("ticket.before-start-commit");
        let refused = false;
        // Read inside the commit this phase already makes, not a separate read right before `startAssignment`: an
        // extra tick between this commit and the Executor's own `start` call breaks its conversation setup.
        await rt.commit(async (tx) => {
          const state = await tx.doc(TicketStateDoc, task.id);
          const record = await tx.doc(TicketRecordDoc, input.ticketId, null);
          // A stop decided before this commit wins: nothing is created, the lane is never unsealed (X-6).
          if (state.stopping === true) {
            refused = true;
            return { status: "terminal", outcome: { status: "aborted" } };
          }
          // Where this period's Executor works, kept across periods so the page can read a file a Report names.
          if (profile) record.workingDir = place?.start.cwd ?? profile.workDir;
          if (input.lane !== null) {
            made.lane = input.lane as ConversationId;
            const resumed = resumeChangeFor(rt.registry, profile, executor.model);
            await configure(tx, made.lane, { ...resumed, ...place?.change });
          } else if (profile) {
            const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: task.id } });
            made.lane = conversation.id;
            const main = await tx.doc(AgentDoc, runtime.root.id);
            await configure(tx, conversation.id, agentChangeFor(runtime, rt.registry, profile, executor.model, input, place?.start ?? { cwd: profile.workDir }, main));
          }
          // The heartbeat clock (S10): how long this Assignment has run when it speaks.
          state.assignmentStartedAt = rt.now();
          // The period is decided from here: it sleeps on the settle signal a Report (or Recovery) delivers. Durable owns
          // the wait, so nothing has to abort a child to wake it, and there is no deadline: a period may wait for a
          // person for as long as it takes, and only a person's stop ends it from the outside.
          return {
            status: "sleeping",
            signals: [TicketSettled.key(settleKeyOf(task.id))],
            checkpoint: { phase: "settle", lane: made.lane ?? null },
          };
        }, context);
        if (refused) {
          await runtime.spans.close(input.ticketId, "aborted");
          return;
        }

        await runtime.failpoint("ticket.after-start-commit");
        await startAssignment(runtime, input, made.lane, (error) => rt.report(error, { kind: "extension" }));
        runtime.started.add(task.id);
        // Deliver holds the Ticket lock while awaiting settlement. The start phase must return before settle can run.
        void runtime.lock(input.ticketId, () => driveDeliveries(runtime, input.ticketId, task.id)).catch((error: unknown) => {
          if (!(error instanceof CoreError)) runtime.reportExtension(error);
        });
      },

      settle: async (task, rt, context) => {
        const runtime = runtimeOf();
        const lane = task.state.checkpoint.lane as ConversationId | null;
        if (lane !== null) await (await rt.conversation(lane, context))?.waitForIdle(context);
        await runtime.failpoint("settle.before-seal");
        // A Ticket that ends owns nothing any more: its running jobs would have no one to report to (issue 02). Before the
        // seal, because once the period is terminal a retry or a Resume can start a successor under the same ticketId, whose
        // jobs a later Ticket-wide kill would take too. Idempotent: a settle that reruns after a crash kills nothing twice.
        await killJobsOfTicket(runtime, task.input.ticketId);

        let finished: Finished | undefined;
        await rt.commit(async (tx) => {
          const state = await tx.doc(TicketStateDoc, task.id);
          const result = state.result;
          if (lane !== null) await configure(tx, lane, { model: null });
          // Unreachable while only report.ts and recovery.ts deliver the signal, and both do it after recording a result
          // in the same period. Faulted rather than aborted, because a store found in this state must stay retryable.
          if (result === null) {
            return { status: "terminal", outcome: { status: "faulted", error: { message: "the settle signal arrived with no recorded result" } } };
          }
          finished = endedAs(result.state);
          return {
            status: "terminal",
            outcome: {
              status: "completed",
              result: { state: result.state ?? "ready", text: result.text, evidence: result.evidence, endedAt: runtime.now(), ...(result.seq === undefined ? {} : { seq: result.seq }), receivedAt: result.at },
            },
          };
        }, context);
        await runtime.failpoint("settle.after-seal");
        await runtime.spans.close(task.input.ticketId, finished !== undefined ? "completed" : "aborted");
        if (finished !== undefined) runtime.emit({ kind: "ticket-finished", ticketId: task.input.ticketId, outcome: finished });
      },
    },
    abort: async (task, rt, context) => {
      await rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
      await killJobsOfTicket(runtimeOf(), task.input.ticketId);
      await runtimeOf().spans.close(task.input.ticketId, "aborted");
    },
  });

  return { Ticket, Opening: createOpeningTask(runtimeOf) };
}
