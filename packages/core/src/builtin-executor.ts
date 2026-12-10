import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import type {
  Assignment,
  ExecutorAgentProfile,
  ExecutorAPI,
  ExecutorContext,
  ExecutorConversation,
  ExecutorRun,
} from "@pivot/extension-api";
import { briefAgainText } from "./messages.ts";
import { readPrompt } from "./prompt-files.ts";
import { toolSections } from "./tool-sections.ts";
import { runSelfCheck, SELF_CHECK_SECTION_KEY, SELF_CHECK_TEXT } from "./builtin-self-check.ts";
import type { BuiltinExecutorOptions } from "./options.ts";

// The core's own Execution capability: an Executor Session in the core's Harness with the coding tools, the
// filtered shell environment (builtin-env.ts) and one work directory per Ticket. It is an ExecutorExtension without being an extension:
// nothing loads it, the core uses it when no Executor entry is configured. The host passes every path in.

const BUILTIN_EXECUTOR_NAME = "pivot.builtin-executor";
export const BUILTIN_EXTENSION_NAME = "pivot.core.builtin-executor";
const BUILTIN_DEFAULT_MAX_TURNS = 120;
// The id a Ticket stores for the built-in Executor. Executor entries cannot take it (the core refuses it at creation).
export const BUILTIN_EXECUTOR_ID = "builtin";
const BUILTIN_EXECUTOR_DESCRIPTION = readPrompt("executor-description.md");

export interface BuiltinExecutor extends ExecutorAPI {
  // Resolves when no self-check loop is running. For tests and shutdown; the core does not need it.
  whenIdle(): Promise<void>;
}

// The built-in Executor runs in-process conversations, not OS panes or processes, so nothing here caps them; a very
// large number stands in for "no limit" without making `maxSessions` optional on the contract.
const BUILTIN_DEFAULT_MAX_SESSIONS = Number.POSITIVE_INFINITY;

const PROMPT = `${readPrompt("executor.md")}\n\n${SELF_CHECK_TEXT}`;

// The text the built-in Executor's agentProfile hands its conversation. Exported so an eval can measure this exact
// text, not a copy of it.
export function builtinExecutorPrompt(): string {
  return PROMPT;
}

// The tools and prompt sections of the built-in Executor; the Ticket's conversation selects it by name through agentProfile.
export function builtinExecutorExtension(): Extension {
  return defineExtension({
    name: BUILTIN_EXTENSION_NAME,
    // The coding tools are entries now (`@pivot/coding-tools`); the core's own bundle keeps the self-check section, so a
    // Pivot with no tool entry still has an Executor and a prompt.
    sections: [...toolSections("executor"), section(SELF_CHECK_SECTION_KEY, () => SELF_CHECK_TEXT)],
  }) as Extension;
}


// Every extension the built-in Executor's profile names, in order: its own first, then the experiment's.
export function builtinExecutorExtensions(): Extension[] {
  // The coding tools and codemode are entries now (`@pivot/coding-tools`); the core's bundle is its section alone.
  return [builtinExecutorExtension()];
}

// The card this Assignment is measured against, in the Executor's own input: revision, state, goal, deliverables, stop and
// every criterion with its check and judged status. It is read-only here; a revision is Main's to write.
function planView(plan: Assignment["plan"]): string {
  if (plan === undefined) return "";
  const lines = [
    `Your plan (rev ${plan.rev} ${plan.state}; what completion is measured against):`,
    `title: ${plan.title}`,
    `goal: ${plan.goal}`,
    `deliverables: ${plan.deliverables.map((item) => `${item.path} (${item.kind}${item.mustExist ? "" : ", optional"})`).join(", ")}`,
    `stop: ${plan.stop}`,
    "criteria:",
  ];
  for (const criterion of plan.criteria) {
    lines.push(`- ${criterion.id} (${criterion.kind}, ${criterion.required ? "required" : "optional"}): ${criterion.statement}`);
    lines.push(`  check: ${JSON.stringify(criterion.check)}`);
  }
  if (plan.nonGoals.length > 0) lines.push(`non-goals: ${plan.nonGoals.join("; ")}`);
  // The card is the owner's; the Executor may say a criterion is wrong but never edit it (a plan write would only propose).
  lines.push("The card and its criteria are its owner's; you cannot change them. If a criterion itself looks wrong, say so in your report instead of working around it.");
  return lines.join("\n");
}

function assignmentInput(assignment: Assignment, briefLost: boolean): string {
  const brief = briefLost && assignment.firstBrief !== undefined ? briefAgainText(assignment.firstBrief, assignment.brief) : assignment.brief;
  const plan = planView(assignment.plan);
  return `${brief}\n\n${plan === "" ? "" : `${plan}\n\n`}${SELF_CHECK_TEXT}`;
}

/** What the core tells its own Executor that no ExecutorContext carries. */
interface BuiltinExecutorCore {
  /** Whether a background job of the Ticket is running: the self-check's "waiting, not done" (builtin-self-check.ts). */
  readonly jobRunning: (ticketId: string) => Promise<boolean>;
  /** Resolves after `ms`, or at once when `signal` aborts (the loop was stopped or replaced). Absent: wall-clock time, which is what a running core wants; a test passes its own. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

// Outside a running core (tests, evals that drive the Executor alone) no job can run.
const NO_JOBS: BuiltinExecutorCore = { jobRunning: async () => false };

// The wait a resume after a passing provider failure sits through (builtin-self-check.ts); `ref: false` so a wait alone does not
// keep the process alive. An aborted wait ends at once and quietly: the loop's `isStopped` says why.
const wallClockSleep = (ms: number, signal?: AbortSignal): Promise<void> => delay(ms, undefined, { ref: false, ...(signal === undefined ? {} : { signal }) }).catch(() => {});

export function createBuiltinExecutor(options: BuiltinExecutorOptions, core: BuiltinExecutorCore = NO_JOBS): BuiltinExecutor {
  const sleep = core.sleep ?? wallClockSleep;
  // The loop running per Ticket and the conversation handle it drives. A reopen in the same process (the object survives)
  // hands a new handle: the old loop is cancelled and the loop re-walked on the new one.
  // A delivery's loop takes over the Ticket's entry (the newest run is the one to watch) and keeps the Assignment number.
  type Entry = { readonly conversation: ExecutorConversation; readonly number: number; cancelled: boolean; readonly wake: AbortController };
  const running = new Map<string, Entry>();
  const stopped = new Set<string>();
  const loops = new Set<Promise<void>>();

  // A loop that lost the Ticket stops waiting too: a sleeping resume must not hold `whenIdle()` for its full wait.
  function cancel(entry: Entry): void {
    entry.cancelled = true;
    entry.wake.abort();
  }

  function watch(ticketId: string, entry: { cancelled: boolean }, loop: Promise<void>): void {
    loops.add(loop);
    // A loop lost in a crash is re-walked by the core's Recovery pass calling start or deliver again.
    void loop
      .catch((error: unknown) => console.error(`${BUILTIN_EXECUTOR_NAME}: self-check for Ticket ${ticketId} failed`, error))
      .finally(() => {
        loops.delete(loop);
        if (running.get(ticketId) === entry) running.delete(ticketId);
      });
  }

  function requireConversation(context: ExecutorContext, ticketId: string) {
    if (!context.conversation) {
      throw new Error(`${BUILTIN_EXECUTOR_NAME}: no executor conversation for Ticket ${ticketId}; the core must apply agentProfile`);
    }
    return context.conversation;
  }

  return {
    kind: "executor",
    name: BUILTIN_EXECUTOR_NAME,
    description: BUILTIN_EXECUTOR_DESCRIPTION,
    maxSessions: options.maxSessions ?? BUILTIN_DEFAULT_MAX_SESSIONS,

    agentProfile(assignment): ExecutorAgentProfile {
      return {
        // The agent entries first, so their tools keep the order the settings file declares them in and the core's own
        // bundle follows, as it did when it held them all; then whatever the person named, then the experiment's.
        extensions: [
          ...(options.agentExtensions ?? []),
          BUILTIN_EXTENSION_NAME,
          ...(options.extensions ?? []),
        ],
        prompt: builtinExecutorPrompt(),
        workDir: join(options.workRoot, assignment.ticketId),
        maxTurns: options.maxTurns ?? BUILTIN_DEFAULT_MAX_TURNS,
        ...(options.thinkingLevel === undefined ? {} : { thinkingLevel: options.thinkingLevel }),
      };
    },

    async start(assignment, context) {
      const { ticketId, number } = assignment;
      const conversation = requireConversation(context, ticketId);
      const current = running.get(ticketId);
      // Same handle and same Assignment: already running. A higher number on the same handle is a Resume: a new Assignment.
      if (current?.conversation === conversation && current.number === number) return;
      if (current) cancel(current);
      const entry = { conversation, number, cancelled: false, wake: new AbortController() };
      running.set(ticketId, entry);
      stopped.delete(ticketId);
      const release = () => {
        if (running.get(ticketId) === entry) running.delete(ticketId);
      };
      let run: ExecutorRun;
      try {
        // The first brief is the first Assignment's input; a later Assignment says only what is new, unless a compaction
        // has folded the message that carried the brief into a summary. The fixed key dedupes in the core: starting again
        // after Recovery returns the original run, whatever this text would have been. Asked before the submit, so a
        // compaction this input itself starts is not seen: the summary then stands for the brief.
        // An Assignment whose own text carries the brief (a retry on another Executor does) needs no second copy.
        const briefLost = assignment.firstBrief !== undefined && !assignment.brief.includes(assignment.firstBrief) && !(await conversation.reads(assignment.firstBrief));
        run = await conversation.submit(assignmentInput(assignment, briefLost), `assign:${number}`);
      } catch (error) {
        release();
        throw error;
      }
      const loop = runSelfCheck({
        ticketId,
        run,
        conversation,
        core: context.core,
        isStopped: () => entry.cancelled || stopped.has(ticketId),
        waitingOnJob: () => core.jobRunning(ticketId),
        nudgeKey: (n) => `nudge:${number}:${n}`,
        continueKey: (n) => `continue:${number}:${n}`,
        resumeKey: (n) => `resume:${number}:${n}`,
        sleep: (ms) => sleep(ms, entry.wake.signal),
      });
      watch(ticketId, entry, loop);
    },

    async deliver(ticketId, input, context, delivery) {
      const conversation = requireConversation(context, ticketId);
      // Steer: the follow-up joins a run that is still going. The key dedupes in the core across restarts.
      const run = await conversation.submit(input, `deliver:${delivery.key}`, { whenBusy: "steer" });
      const current = running.get(ticketId);
      if (current) cancel(current);
      const entry = { conversation, number: current?.number ?? 0, cancelled: false, wake: new AbortController() };
      running.set(ticketId, entry);
      const loop = runSelfCheck({
        ticketId,
        run,
        conversation,
        core: context.core,
        isStopped: () => entry.cancelled || stopped.has(ticketId),
        waitingOnJob: () => core.jobRunning(ticketId),
        nudgeKey: (n) => `nudge:${delivery.key}:${n}`,
        continueKey: (n) => `continue:${delivery.key}:${n}`,
        resumeKey: (n) => `resume:${delivery.key}:${n}`,
        sleep: (ms) => sleep(ms, entry.wake.signal),
      });
      watch(ticketId, entry, loop);
    },

    async stop(ticketId) {
      stopped.add(ticketId);
      const current = running.get(ticketId);
      if (current) current.wake.abort();
    },

    async whenIdle() {
      while (loops.size > 0) await Promise.allSettled([...loops]);
    },
  };
}
