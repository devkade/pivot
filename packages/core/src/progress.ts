import type { TaskId, Tx } from "@earendil-works/pi-durable";
import type { ProgressInput, ProgressResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc, type TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { noteText, progressText } from "./messages.ts";
import { report } from "./report.ts";
import { checkProgressRate } from "./progress-rate.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, isEnded } from "./ticket-lookup.ts";
import { clip } from "./view-text.ts";

// A heartbeat's throttle (S10): at most one heartbeat reaches the Main Session in this window, and only when what it says
// changed. It is a constant and not a setting on purpose: Pivot's settings carry counts and sizes, never timings
// (docs/environments.md), and how often a Ticket may speak is a property of the loop, not of a deployment.
const PROGRESS_RELAY_INTERVAL_MS = 15 * 60_000;
const PROGRESS_STEP_MAX = 120;
const PROGRESS_DETAIL_MAX = 160;

// News bypasses the fifteen-minute heartbeat cadence, but shares the three-minute minimum interval with all progress.
// It exists for findings the person should hear before the result. Further bounds are a
// cap per period, high enough for a handful of real turns in a long Ticket and low enough that a session cannot turn a
// thread into a log, and the length of the text: the tool's schema declares it, `progress` checks the same constant again,
// and nothing anywhere trims a note to fit.
export const NOTE_CAP = 12;
export const NOTE_MAX = 600;

type Live = { readonly taskId: TaskId; readonly state: TicketStateValue };

type HeartbeatDecision =
  | { readonly kind: "relay"; readonly taskId: TaskId; readonly content: string; readonly startedAt: number }
  | { readonly kind: "skipped"; readonly reason: "unchanged" | "rate"; readonly waitMs: number }
  | { readonly kind: "ignored" };

type NewsDecision =
  | { readonly kind: "relay"; readonly taskId: TaskId; readonly text: string; readonly sent: number }
  | { readonly kind: "repeat" }
  | { readonly kind: "capped"; readonly cap: number }
  | { readonly kind: "ignored" };

// Both forms make the same two live checks before they may write anything: the Ticket exists, and it has not ended and has
// not had a stop decided. What differs is only what each then relays.
async function liveIn(tx: Tx, ticketId: string, call: string): Promise<Live | undefined> {
  const record = await findTicketIn(tx, ticketId);
  if (!record) throw new CoreError("unknown_ticket", `${call}: no Ticket ${ticketId}`);
  if (isEnded(record)) return undefined;
  const state = await tx.doc(TicketStateDoc, record.id as TaskId);
  if (state.stopping === true) return undefined;
  return { taskId: record.id as TaskId, state };
}

// The Executor Session's one mid-work call (S10, S11). It rides the Report relay on purpose: a `progress` Report is already
// the state that never ends a Ticket and never records a result, and Main already passes Reports on in one thread. Without
// `note` it is a heartbeat (S10): a step, a command, a blocker, a stored memory of the last relayed one, and a throttle, so
// a chatty session cannot turn a thread into a log. With `note` it is a news report (S11): the same state, but the words go
// out as soon as the shared three-minute minimum permits, marked as something the person should hear. Both move
// `lastProgressAt` through the accepted Report commit, so a
// working Ticket never looks stalled, and neither counts as the run having reported, so the self-check still asks for a
// result.
export async function progress(rt: Runtime, input: ProgressInput): Promise<ProgressResult> {
  if (typeof input?.ticketId !== "string" || input.ticketId === "" || typeof input.step !== "string" || input.step.trim() === "") {
    throw new CoreError("invalid_input", "progress: ticketId and a non-empty step are required");
  }
  for (const [name, value] of [
    ["step", input.step],
    ["detail", input.detail],
    ["blocker", input.blocker],
    ["note", input.note],
  ] as const) {
    if (value !== undefined && typeof value !== "string") throw new CoreError("invalid_input", `progress: ${name} must be a string`);
  }
  const note = input.note?.trim();
  if (note === "") throw new CoreError("invalid_input", "progress: note must not be empty");
  if (note !== undefined && note.length > NOTE_MAX) throw new CoreError("invalid_input", `progress: note is longer than ${NOTE_MAX} characters`);
  if (note !== undefined) return news(rt, input.ticketId, note);
  return heartbeat(rt, input);
}

async function heartbeat(rt: Runtime, input: ProgressInput): Promise<ProgressResult> {
  const now = rt.now();
  const step = clip(input.step, PROGRESS_STEP_MAX);
  const detail = input.detail === undefined ? undefined : clip(input.detail, PROGRESS_DETAIL_MAX);
  const blocker = input.blocker === undefined ? undefined : clip(input.blocker, PROGRESS_DETAIL_MAX);
  // What the throttle compares: the words, never the clock. Elapsed time changes on every call and is not news.
  const content = JSON.stringify([step, detail ?? "", blocker ?? ""]);

  const decision = await rt.harness.commit(async (tx): Promise<HeartbeatDecision> => {
    const live = await liveIn(tx, input.ticketId, "progress");
    if (live === undefined) return { kind: "ignored" };
    await checkProgressRate(tx, input.ticketId, now);
    const last = live.state.latestProgress;
    if (last !== undefined) {
      if (last.content === content) return { kind: "skipped", reason: "unchanged", waitMs: Math.max(0, last.at + PROGRESS_RELAY_INTERVAL_MS - now) };
      if (now - last.at < PROGRESS_RELAY_INTERVAL_MS) return { kind: "skipped", reason: "rate", waitMs: PROGRESS_RELAY_INTERVAL_MS - (now - last.at) };
    }
    return { kind: "relay", taskId: live.taskId, content, startedAt: live.state.assignmentStartedAt ?? now };
  }, CTX);

  if (decision.kind === "ignored") return { result: "ignored" };
  if (decision.kind === "skipped") return { result: "skipped", reason: decision.reason, waitMs: decision.waitMs };

  const relayed = await report(rt, {
    ticketId: input.ticketId,
    state: "progress",
    heartbeat: true,
    text: progressText({ step, ...(detail === undefined ? {} : { detail }), ...(blocker === undefined ? {} : { blocker }) }, Math.max(0, now - decision.startedAt)),
  });
  if (relayed.result !== "accepted") return { result: "ignored" };
  // After the relay, never before it: a crash in between can repeat one heartbeat, but no heartbeat that reached the Main
  // Session is ever forgotten by the throttle.
  await rt.harness.commit(async (tx) => {
    (await tx.doc(TicketStateDoc, decision.taskId)).latestProgress = { content: decision.content, at: now };
  }, CTX);
  return { result: "relayed", at: now };
}

// The news form. The step stays required and is where the run is, not the news: it is validated like any other progress
// call and is not relayed with the note line, because a news report is one thing for Main to pass on in one or two
// sentences. A relayed note restarts the heartbeat's window: to the person it is a line in the thread like a heartbeat, so
// a heartbeat right behind it would be two lines where one says the work is alive. Only the window's start moves; the
// remembered content stays the last heartbeat's, because the person has not seen the note's step as a heartbeat.
async function news(rt: Runtime, ticketId: string, note: string): Promise<ProgressResult> {
  const text = noteText(note);

  // The last note this period relayed, as the relay stored it: the same words again say nothing new, so they are refused
  // rather than relayed a second time. `report`'s own repeat check compares whole Reports, which two calls are not.
  const decision = await rt.harness.commit(async (tx): Promise<NewsDecision> => {
    const live = await liveIn(tx, ticketId, "progress");
    if (live === undefined) return { kind: "ignored" };
    await checkProgressRate(tx, ticketId, rt.now());
    const latest = live.state.latestReport;
    if (latest?.note === true && latest.text === text) return { kind: "repeat" };
    const sent = live.state.notes ?? 0;
    if (sent >= NOTE_CAP) return { kind: "capped", cap: NOTE_CAP };
    return { kind: "relay", taskId: live.taskId, text, sent };
  }, CTX);

  if (decision.kind === "repeat") return { result: "repeat" };
  if (decision.kind === "capped") return { result: "capped", cap: decision.cap };
  if (decision.kind === "ignored") return { result: "ignored" };

  const now = rt.now();
  const relayed = await report(rt, { ticketId, state: "progress", note: true, text: decision.text });
  if (relayed.result !== "accepted") return { result: "ignored" };
  // After the relay, never before it: a crash in between can spend one note of the cap twice, but no note that reached the
  // Main Session is ever forgotten by the count.
  await rt.harness.commit(async (tx) => {
    const state = await tx.doc(TicketStateDoc, decision.taskId);
    state.notes = decision.sent + 1;
    state.latestProgress = { content: state.latestProgress?.content ?? "", at: now };
  }, CTX);
  return { result: "relayed", at: now };
}
