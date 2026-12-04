import { AgentDoc, configure, defineTask } from "@earendil-works/pi-durable";
import type { AgentChange, ConversationId, ModelRef, RegistrySnapshot, TaskId } from "@earendil-works/pi-durable";
import { CORE_EXTENSION_NAMES, profilePrompt, type Assignment, type ExecutorAgentProfile } from "@pivot/extension-api";
import { assignmentOf, startAssignment } from "./assignment.ts";
import { CTX } from "./ctx.ts";
import { driveDeliveries } from "./deliver.ts";
import { TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { killJobsOfTicket } from "./jobs.ts";
import { appendPrompt, replaceWorkspaceFailed, workDirText, workspaceFailedText, workspaceText } from "./messages.ts";
import type { Runtime, TicketTask } from "./runtime-context.ts";
import { createOpeningTask } from "./thread-opening.ts";
import type { TicketCheckpoint, TicketInput, TicketResult } from "./ticket-types.ts";

const LATCH_SLEEP_MS = 7 * 24 * 3600_000;
// A Ticket whose Executor is not available waits in its start phase and looks again at this interval (and after a restart).
const EXECUTOR_RECHECK_MS = 30_000;

// Where a new Executor conversation starts: the Ticket's worktree when it has a workspace, else its own directory. Made
// before the start commit and again if that commit is lost to a crash: the host reuses a worktree already there. A
// workspace that cannot be made leaves the Executor in the Ticket's directory, told why, so it can report it.
type Start = { readonly cwd: string; readonly line?: string; readonly context?: string; readonly failed?: true };

async function startOf(runtime: Runtime, input: TicketInput, profile: ExecutorAgentProfile, signal: AbortSignal): Promise<Start> {
  const workspace = input.workspace;
  const workspaces = runtime.options.workspaces;
  if (workspace === undefined || workspaces === undefined) return { cwd: profile.workDir };
  try {
    const made = await workspaces.prepare({ ...workspace, workDir: profile.workDir }, signal);
    return { cwd: made.cwd, line: workspaceText(workspace.root, workspace.branch, made.base), context: made.context };
  } catch (error) {
    return { cwd: profile.workDir, line: workspaceFailedText(workspace.root, error instanceof Error ? error.message : String(error)), failed: true };
  }
}

// A later period keeps its conversation's cwd and prompt, unless the worktree could not be made before and can now: then
// the conversation moves into it, so a cause the person fixed takes effect with the next period. A worktree that fails
// again for another reason swaps only that line, so the Executor never reports a cause already fixed and the rest of its
// prompt stays as it was created.
async function placeOf(runtime: Runtime, input: TicketInput, profile: ExecutorAgentProfile, signal: AbortSignal): Promise<{ start: Start; move: boolean; instructions?: string }> {
  const start = await startOf(runtime, input, profile, signal);
  if (input.lane === null || input.workspace === undefined) return { start, move: false };
  const agent = await runtime.harness.snapshot(AgentDoc, input.lane as ConversationId, CTX);
  if (agent?.cwd !== start.cwd) return { start, move: true };
  const current = agent.instructions ?? "";
  const swapped = start.failed === true && start.line !== undefined && !current.includes(start.line) ? replaceWorkspaceFailed(current, profile.workDir, input.workspace.root, start.line) : undefined;
  return swapped === undefined ? { start, move: false } : { start, move: false, instructions: swapped };
}

function agentChangeFor(runtime: Runtime, registry: RegistrySnapshot, profile: ExecutorAgentProfile, model: ModelRef, start: Start): AgentChange {
  // A name the person wrote in config but nothing registered (a disabled extension, a typo) is skipped with a warning:
  // refusing here would take down every Ticket, and the missing capability is a state the Health board can show (B2).
  const extensions = [CORE_EXTENSION_NAMES.executor, ...profile.extensions].flatMap((name) => {
    const extension = registry.extension(name);
    if (extension) return [extension];
    console.warn(`pivot: Executor extension "${name}" is not installed; the Ticket runs without it`);
    return [];
  });
  return {
    model,
    // This lane is owned by a Ticket task on Main and would otherwise copy Main's policy.
    compaction: null,
    thinkingLevel: profile.thinkingLevel ?? runtime.options.thinkingLevel ?? "medium",
    extensions,
    // Every Executor with an agentProfile gets its Ticket's own directory named here, then the host's suffix: the one
    // place the core applies both. `instructions` is Durable's field on the agent document, not Pivot's name for this text.
    // A workspace adds its line after the directory's and the repository's context files after the host's suffix, the way
    // a project's rules sit below the instance's.
    instructions: appendPrompt(
      appendPrompt(appendPrompt(appendPrompt(profilePrompt(profile), workDirText(start.cwd)), start.line), runtime.options.executorPromptSuffix),
      start.context,
    ),
    cwd: start.cwd,
    ...(profile.maxTurns === undefined ? {} : { maxTurns: profile.maxTurns }),
  };
}

// Durable keeps the extensions a conversation was created with; a resumed period re-selects them from the current
// profile, as Main's root does its bundle on every open, so an agent entry whose scope changed since reaches it. Only
// the extensions: instructions, workDir, thinking level and maxTurns stay as the conversation was created.
function resumeChangeFor(runtime: Runtime, registry: RegistrySnapshot, profile: ExecutorAgentProfile | undefined, model: ModelRef): AgentChange {
  return profile ? { model, extensions: agentChangeFor(runtime, registry, profile, model, { cwd: profile.workDir }).extensions } : { model };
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
        const made: { lane?: ConversationId; latch?: TaskId } = {};
        const place = profile ? await placeOf(runtime, input, profile, rt.signal) : undefined;

        await runtime.failpoint("ticket.before-start-commit");
        let refused = false;
        // Read inside the commit this phase already makes, not a separate read right before `startAssignment`: an
        // extra tick between this commit and the Executor's own `start` call breaks its conversation setup.
        await rt.commit(async (tx) => {
          const state = await tx.doc(TicketStateDoc, task.id);
          // A stop decided before this commit wins: nothing is created, the lane is never unsealed (X-6).
          if (state.stopping === true) {
            refused = true;
            return { status: "terminal", outcome: { status: "aborted" } };
          }
          if (input.lane !== null) {
            made.lane = input.lane as ConversationId;
            const resumed = resumeChangeFor(runtime, rt.registry, profile, executor.model);
            const moved = place?.move && profile ? agentChangeFor(runtime, rt.registry, profile, executor.model, place.start) : undefined;
            await configure(tx, made.lane, moved ? { ...resumed, cwd: moved.cwd, instructions: moved.instructions } : place?.instructions ? { ...resumed, instructions: place.instructions } : resumed);
          } else if (profile) {
            const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: task.id } });
            made.lane = conversation.id;
            await configure(tx, conversation.id, agentChangeFor(runtime, rt.registry, profile, executor.model, place?.start ?? { cwd: profile.workDir }));
          }
          const latch = await tx.createTask(Latch, null, { ownership: { kind: "task", taskId: task.id } });
          made.latch = latch;
          state.assignments = 1;
          // The heartbeat clock (S10): how long this Assignment has run when it speaks.
          state.assignmentStartedAt = rt.now();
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

        let completed = false;
        let dropped = false;
        await rt.commit(async (tx) => {
          const state = await tx.doc(TicketStateDoc, task.id);
          const result = state.result;
          if (lane !== null) await configure(tx, lane, { model: null });
          if (result === null) return { status: "terminal", outcome: { status: "aborted", reason: "the latch settled without a result" } };
          completed = true;
          dropped = result.state === "dropped";
          return {
            status: "terminal",
            outcome: {
              status: "completed",
              result: { state: result.state ?? "ready", text: result.text, evidence: result.evidence, endedAt: runtime.now(), assignments: state.assignments },
            },
          };
        }, context);
        await runtime.failpoint("settle.after-seal");
        // A Ticket that ended owns nothing any more: its running jobs would have no one to report to (issue 02).
        await killJobsOfTicket(runtime, task.input.ticketId);
        await runtime.spans.close(task.input.ticketId, completed ? "completed" : "aborted");
        if (completed) runtime.emit({ kind: "ticket-finished", ticketId: task.input.ticketId, outcome: dropped ? "dropped" : "completed" });
      },
    },
    abort: async (task, rt, context) => {
      await rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
      await killJobsOfTicket(runtimeOf(), task.input.ticketId);
      await runtimeOf().spans.close(task.input.ticketId, "aborted");
    },
  });

  return { Ticket, Latch, Opening: createOpeningTask(runtimeOf) };
}
