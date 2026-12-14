// What an open Ticket's Executor is doing now, for `read_tickets` and anything else that reads a TicketView. Read from
// Durable's own records and owned jobs, never from the newest Report: both working and stopped Tickets may be silent.
import { AgentDoc, type ConversationId, LiveDoc, type LiveState, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { TicketActivity } from "./api.ts";
import { CTX } from "./ctx.ts";
import { ticketJobRunning } from "./jobs.ts";
import type { ReadRuntime } from "./runtime-context.ts";
import { checkpointOf, inputOf, isEnded, laneIn, type TicketRecord } from "./ticket-lookup.ts";
import { ACTIVITY_ARGUMENT_MAX, clip } from "./view-text.ts";

// The argument that says what a call is doing, by the names the coding tools use; else the first string argument.
const TELLING_ARGUMENTS = ["command", "path", "code", "query", "url"];

type TaskRecordOf = NonNullable<Awaited<ReturnType<Tx["task"]>>>;
type RunningTool = NonNullable<NonNullable<TicketActivity["run"]>["tool"]>;

function argumentOf(args: unknown): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const record = args as Record<string, unknown>;
  const key = TELLING_ARGUMENTS.find((name) => typeof record[name] === "string") ?? Object.keys(record).find((name) => typeof record[name] === "string");
  return key === undefined ? undefined : clip(record[key] as string, ACTIVITY_ARGUMENT_MAX);
}

const live = (task: TaskRecordOf): boolean => task.state.status !== "terminal" && task.state.status !== "completing";

function toolOf(task: TaskRecordOf, state: Readonly<LiveState>): RunningTool | undefined {
  if (!live(task) || task.startedAt === undefined) return undefined;
  const input = task.input as { kind?: string; call?: { name?: string; arguments?: unknown } };
  const checkpoint = (task.state.checkpoint ?? {}) as { phase?: string; arguments?: unknown };
  const name = input.kind === "nested" ? input.call?.name : state.tools?.find((slot) => slot.taskId === task.id)?.name;
  const argument = argumentOf(checkpoint.phase === "execute" ? checkpoint.arguments : input.call?.arguments);
  return { name: name ?? "a tool", since: task.startedAt, ...(argument === undefined || argument === "" ? {} : { argument }) };
}

// The run's generation task, and the oldest of its round's tool calls still running (the round is in its checkpoint).
async function inFlight(tx: Tx, state: Readonly<LiveState>, generation: TaskId): Promise<{ tool?: RunningTool; generationSince?: number }> {
  const task = await tx.task(generation);
  if (task === undefined) return {};
  const checkpoint = (live(task) ? task.state.checkpoint : undefined) as { phase?: string; tools?: TaskId[] } | undefined;
  const tools: RunningTool[] = [];
  for (const id of checkpoint?.phase === "tools" ? (checkpoint.tools ?? []) : []) {
    const toolTask = await tx.task(id);
    const tool = toolTask === undefined ? undefined : toolOf(toolTask, state);
    if (tool !== undefined) tools.push(tool);
  }
  const oldest = tools.sort((a, b) => a.since - b.since)[0];
  if (oldest !== undefined) return { tool: oldest };
  return task.startedAt === undefined ? {} : { generationSince: task.startedAt };
}

// Whether the conversation ever started a run: a run's first generation is a `pi.generation` task, kept once terminal.
async function ranBefore(rt: ReadRuntime, lane: ConversationId): Promise<boolean> {
  return rt.harness.commit(async (tx) => (await tx.scanTasks({ conversationId: lane, kind: "pi.generation" }, 1)).items.length > 0, CTX);
}

// The newest moment the conversation recorded anything: the newest entries read back, whose messages carry their own
// timestamps (`model[].timestamp`). A few are read because a bookkeeping entry (a Report's marker, a reset) carries none.
const NEWEST_ENTRIES = 6;
async function lastActivityAtOf(rt: ReadRuntime, lane: ConversationId): Promise<number | undefined> {
  const page = await rt.harness.commit((tx) => tx.scanEntries({ conversationId: lane, order: "descending" }, NEWEST_ENTRIES), CTX);
  let newest: number | undefined;
  for (const entry of page.items) {
    for (const message of entry.model ?? []) {
      const at = (message as { readonly timestamp?: unknown }).timestamp;
      if (typeof at === "number" && (newest === undefined || at > newest)) newest = at;
    }
  }
  return newest;
}

/**
 * The activity of an open Ticket's Executor conversation. If the start phase settled without one, the Executor's
 * activity is unavailable. A conversation that ran before and is not busy reports how its newest run ended: Durable
 * keeps `runFailure` until the next run starts, so no failure means the newest run answered.
 */
async function activityOf(rt: ReadRuntime, record: TicketRecord): Promise<TicketActivity | undefined> {
  if (isEnded(record)) return undefined;
  const lane = (await rt.harness.commit((tx) => laneIn(tx, record), CTX)) as ConversationId | null;
  if (lane === null) return checkpointOf(record)?.phase === "settle" ? { unavailable: true } : undefined;
  const state = await rt.harness.snapshot(LiveDoc, lane, CTX);
  if (state === undefined) return undefined;
  const lastActivityAt = await lastActivityAtOf(rt, lane);
  const seen = lastActivityAt === undefined ? {} : { lastActivityAt };
  const run = state.run;
  if (run === undefined) {
    const failure = state.runFailure;
    if (failure === undefined) return (await ranBefore(rt, lane)) ? { lastRun: { ended: "answered" }, ...seen } : undefined;
    return { lastRun: { ended: failure.reason, ...(failure.detail === undefined ? {} : { detail: failure.detail }) }, ...seen };
  }
  const maxTurns = (await rt.harness.snapshot(AgentDoc, lane, CTX))?.maxTurns;
  const now = await rt.harness.commit((tx) => inFlight(tx, state, run.taskId), CTX);
  return { run: { turns: run.turns, ...(maxTurns === undefined ? {} : { maxTurns }), ...now }, ...seen };
}

/** `{ activity }` for a TicketView, or nothing when there is no activity to describe. */
export async function activityField(rt: ReadRuntime, record: TicketRecord): Promise<{ readonly activity?: TicketActivity }> {
  if (isEnded(record)) return {};
  const [activity, jobRunning] = await Promise.all([activityOf(rt, record), ticketJobRunning(rt, inputOf(record).ticketId)]);
  if (jobRunning) return { activity: { ...activity, jobRunning: true } };
  return activity === undefined ? {} : { activity };
}
