// The loop stop (#140; the runaway run of #41, the `find_tickets` loop of #44): a run that sends the same tool calls
// round after round is told once that it is repeating itself, and if it goes on, its run is ended. Main's is opt-in
// (`main.loopRounds`); the built-in Executor's always runs, because its runs have no default turn limit (#700).
//
// The rule, read from the run's own entries after every tool round (`afterTools`): a loop is `rounds` tool rounds in a row
// whose calls are the same (tool names and arguments, in call order; parallel calls make one round), with no input placed
// between them. Results and errors are not compared: in list mode `read_tickets` stamps every answer with the time it was
// read (`asof`) and activity ages, so the #44 rounds never had equal results. That is why the rule is opt-in: a call whose
// result changes (a state that moves, a transient error that clears on a retry) can still be counted as a repeat. What a
// Main run waits for does not arrive inside it: Reports, job results and a person's messages are follow-ups (report.ts,
// job-task.ts, receive.ts) placed once the run ends, so repeating a call to wait for one only holds it back.
//
// At `rounds` repeated rounds a steer tells the model so; its entry keeps the calls it warned about. Once the steer is
// placed, `rounds` more rounds of those same calls end the run as a terminating round (`AfterToolsDecision`): it ends
// `done`, and the final boundary places what queued behind it, so a waiting Report reaches Main and nothing queued is
// withdrawn. Other calls after the steer start a new count, with a steer of their own.
//
// A run the loop touched may still owe a person an answer: a terminating round settles its inputs `done` on the last tool
// round, not on a reply, and a run that stops with no text after the steer is skipped by the reply nudge. `afterRun`
// queues one follow-up naming the threads such a run owes (reply-nudge.ts), keyed by its answer entry.
// It reads only what the run wrote, the stop marker the ending task appends or the steer, never the current count: the
// settle hook is installed with the task, so a restart with the loop stop off or with another count still settles a run
// the old setting ended. Only detection (`afterTools`) is gated on the count.
//
import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AssistantEntry, defineTask, GenerationTask, hook, hookTask } from "@earendil-works/pi-durable";
import type { AfterToolsDecision, EntryId, EntryRecord, HookApi, HookRegistration, RunSummary } from "@earendil-works/pi-durable";
import { loopSteerText } from "./messages.ts";
import type { FailpointName } from "./failpoints.ts";
import type { PivotEvent } from "./events.ts";

/**
 * What the loop stop task reports through: the core's failpoint and event sink. A Runtime satisfies it, and naming only
 * these two keeps this module out of the Runtime's import cycle (check-deps B16).
 */
export interface LoopStopRuntime {
  failpoint(name: FailpointName): Promise<void>;
  emit(event: PivotEvent): void;
}

/**
 * Which run the loop stop guards: Main's (opt-in) or the built-in Executor's (always on).
 */
export type LoopRole = "main" | "executor";

// Roles. Main's loop stop is opt-in (`main.loopRounds`, off by default: a call whose result moves can be a repeat);
// the built-in Executor's runs have no default turn limit (#700, #41), so its repeat signal always runs. Same rule and
// same task code, under two task names and two sets of events.
//
/**
 * Rounds of the same tool calls, with no input between, that may appear in one Executor run before the stop steers it.
 * Measured on the pivot-dev snapshot of 2026-12-15 03:51: of 49,664 stretches of repeated calls in 360 Executor
 * conversations the longest was 6 rounds (4 stretches reached 6: bash polls of a long command and a read of a job's
 * output). 8 leaves two rounds over anything ever recorded, so no stretch there would have been steered, and a run that
 * really loops is told at 8 and ended at 16.
 */
export const EXECUTOR_LOOP_ROUNDS = 8;

interface LoopKind {
  readonly task: string;
  readonly steered: "main-loop-steered" | "executor-loop-steered";
  readonly stopped: "main-loop-stopped" | "executor-loop-stopped";
  readonly steer: "loop-steer" | "loop-steer-executor";
}

const LOOP_KINDS: Record<LoopRole, LoopKind> = {
  main: { task: "pivot.loop-stop", steered: "main-loop-steered", stopped: "main-loop-stopped", steer: "loop-steer" },
  executor: { task: "pivot.executor-loop-stop", steered: "executor-loop-steered", stopped: "executor-loop-stopped", steer: "loop-steer-executor" },
};

/** The entry kind of the steer, so the walk back over a run tells it from an input that ends the count. */
const LOOP_STEER_ENTRY = "pivot.loop-steer";

type LoopAction = { readonly action: "steer" | "terminate"; readonly tools: string[]; readonly rounds: number; readonly signature: string };
type LoopStopInput = LoopAction & { readonly assistant: number };

/** The task an `afterTools` hook asks for when a run loops: it places the steer, or ends the run. */
export function createLoopStopTask(runtimeOf: (() => LoopStopRuntime) | undefined, role: LoopRole = "main") {
  const kind = LOOP_KINDS[role];
  return defineTask<LoopStopInput, { phase: "act" }, AfterToolsDecision | null>({
    name: kind.task,
    version: 1,
    initial: () => ({ phase: "act" }),
    phases: {
      act: async (task, rt, context) => {
        const runtime = runtimeOf?.();
        const { action, tools, rounds, signature, assistant } = task.input;
        await runtime?.failpoint("loop-stop.before-commit");
        if (action === "terminate") {
          // The marker names the round the loop stop ended, in the commit that asks for the end, for `afterRun` to settle.
          await rt.commit(async (tx) => {
            await tx.appendEntry(rt.conversationId, { kind: LOOP_STOP_ENTRY, data: { assistant } });
            return { status: "terminal", outcome: { status: "completed", result: { terminate: true } } };
          }, context);
        } else {
          const conversation = await rt.conversation(rt.conversationId, context);
          // Admitted in the terminal commit: the round's end places it, before the next request.
          await rt.commit(async (tx) => {
            await conversation?.admit(tx, {
              type: "input",
              content: loopSteerText(tools, rounds, kind.steer),
              requestId: `loop-steer:${assistant}`,
              whenBusy: "steer",
              entry: { kind: LOOP_STEER_ENTRY, data: { tools, rounds, signature } },
            });
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }, context);
        }
        await runtime?.failpoint("loop-stop.after-commit");
        // After the commit and before the generation acts on it: a crash between the two loses the notice, not the effect.
        runtime?.emit({ kind: action === "terminate" ? kind.stopped : kind.steered, tools, rounds });
      },
    },
    abort: (_task, rt, context) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });
}

type LoopStopTask = ReturnType<typeof createLoopStopTask>;

/** A run's loop detection: `afterTools` asks for a steer after `rounds` repeated rounds and for the end after as many more. */
export function createLoopStopHook(task: LoopStopTask, rounds: number): HookRegistration {
  return hook(GenerationTask, {
    async afterTools(assistant: EntryId, _results: readonly EntryId[], api: HookApi, context: Context) {
      const action = await loopAction(api, assistant, rounds, context);
      return action === undefined ? undefined : { tasks: [hookTask(task, { ...action, assistant })] };
    },
  });
}

/** The entry kind of the stop marker: the terminating round's assistant entry, appended by the task that asked for it. */
const LOOP_STOP_ENTRY = "pivot.loop-stop";

/** Check a terminating round for its stop marker or a silent answer for a preceding steer. */
export async function loopLeftUnanswered(api: HookApi, run: RunSummary, context: Context): Promise<boolean> {
  // The marker follows the round's results, past `run.last`; the steer is inside the run.
  const query = run.reason === "terminate" ? { minEntryId: run.answer } : { minEntryId: run.first, maxEntryId: run.last };
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries({ ...query, order: "ascending" }, PAGE, cursor, context);
    for (const entry of page.items) {
      if (run.reason === "terminate" && entry.kind === LOOP_STOP_ENTRY && (entry.data as { assistant?: unknown } | undefined)?.assistant === run.answer) return true;
      if (run.reason === "answer" && entry.kind === LOOP_STEER_ENTRY) return true;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return false;
}

const PAGE = 50;

// Walks back from this round's answer while the rounds repeat it. A steer about these same calls splits the count: the
// rounds after it decide the end. A steer about other calls is an input like any other and ends the count. The walk
// stops at twice `limit` rounds, past which the answer cannot change.
async function loopAction(api: HookApi, assistant: EntryId, limit: number, context: Context): Promise<LoopAction | undefined> {
  const latest = await api.entry(assistant, context);
  const message = latest?.model?.find((each): each is AssistantMessage => each.role === "assistant");
  if (message === undefined) return undefined;
  const signature = signatureOf(message);
  if (signature === "") return undefined;
  const tools = [...new Set(callsOf(message).map((call) => call.name))];
  const steer = (rounds: number): LoopAction | undefined => (rounds >= limit ? { action: "steer", tools, rounds, signature } : undefined);
  let repeated = 0;
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries({ maxEntryId: assistant, order: "descending" }, PAGE, cursor, context);
    for (const entry of page.items) {
      if (entry.kind === LOOP_STEER_ENTRY && (entry.data as { signature?: unknown } | undefined)?.signature === signature) {
        return repeated >= limit ? { action: "terminate", tools, rounds: repeated, signature } : undefined;
      }
      const step = stepOf(entry, signature);
      if (step === "end") return steer(repeated);
      if (step === "round") repeated += 1;
      if (repeated >= 2 * limit) return steer(repeated);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return steer(repeated);
}

// What one entry is to the count: a repeated round, nothing (a tool result, an entry the model never reads), or the end
// (another round, any input placed into the run, a compaction or reset).
function stepOf(entry: EntryRecord, signature: string): "round" | "skip" | "end" {
  if (AssistantEntry.is(entry)) {
    const message = entry.model?.find((each): each is AssistantMessage => each.role === "assistant");
    return message !== undefined && signatureOf(message) === signature ? "round" : "end";
  }
  if (entry.head !== undefined) return "end";
  return (entry.model ?? []).every((each) => each.role === "toolResult") ? "skip" : "end";
}

function callsOf(message: AssistantMessage) {
  return message.content.flatMap((part) => (part.type === "toolCall" ? [part] : []));
}

// Names and arguments of a round's calls, in call order; empty for an answer, which is never a repeat. Object keys are
// sorted at every depth, so the same arguments in another key order are the same call; array order is kept.
function signatureOf(message: AssistantMessage): string {
  return callsOf(message)
    .map((call) => `${call.name}\u0000${JSON.stringify(canonical(call.arguments))}`)
    .join("\u0001");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonical(record[key])]));
}
