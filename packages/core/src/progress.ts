import type { TaskId } from "@earendil-works/pi-durable";
import type { ProgressInput, ProgressResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { progressText } from "./messages.ts";
import { report } from "./report.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, isEnded } from "./ticket-lookup.ts";
import { clip } from "./view-text.ts";

// A heartbeat's throttle (S10): at most one heartbeat reaches the Main Session in this window, and only when what it says
// changed. It is a constant and not a setting on purpose: Pivot's settings carry counts and sizes, never timings
// (docs/environments.md), and how often a Ticket may speak is a property of the loop, not of a deployment.
export const PROGRESS_RELAY_INTERVAL_MS = 3 * 60_000;
export const PROGRESS_STEP_MAX = 120;
export const PROGRESS_DETAIL_MAX = 160;

type Decision =
  | { readonly kind: "relay"; readonly taskId: TaskId; readonly content: string; readonly startedAt: number }
  | { readonly kind: "skipped"; readonly reason: "unchanged" | "rate"; readonly waitMs: number }
  | { readonly kind: "ignored" };

// The Executor Session's heartbeat (S10). It rides the Report relay on purpose: a `progress` Report is already the state
// that never ends a Ticket and never records a result, and Main already passes Reports on in one thread. What this adds is
// what a model can produce cheaply (a step, a command, a blocker), a stored memory of the last relayed heartbeat, and a
// throttle, so a chatty session cannot turn a thread into a log. Nothing is written when the heartbeat is skipped: the last
// relayed step stays what a person and the status surface see, at most one window old.
export async function progress(rt: Runtime, input: ProgressInput): Promise<ProgressResult> {
  if (typeof input?.ticketId !== "string" || input.ticketId === "" || typeof input.step !== "string" || input.step.trim() === "") {
    throw new CoreError("invalid_input", "progress: ticketId and a non-empty step are required");
  }
  for (const [name, value] of [
    ["step", input.step],
    ["detail", input.detail],
    ["blocker", input.blocker],
  ] as const) {
    if (value !== undefined && typeof value !== "string") throw new CoreError("invalid_input", `progress: ${name} must be a string`);
  }

  const now = rt.now();
  const step = clip(input.step, PROGRESS_STEP_MAX);
  const detail = input.detail === undefined ? undefined : clip(input.detail, PROGRESS_DETAIL_MAX);
  const blocker = input.blocker === undefined ? undefined : clip(input.blocker, PROGRESS_DETAIL_MAX);
  // What the throttle compares: the words, never the clock. Elapsed time changes on every call and is not news.
  const content = JSON.stringify([step, detail ?? "", blocker ?? ""]);

  const decision = await rt.harness.commit(async (tx): Promise<Decision> => {
    const record = await findTicketIn(tx, input.ticketId);
    if (!record) throw new CoreError("unknown_ticket", `progress: no Ticket ${input.ticketId}`);
    if (isEnded(record)) return { kind: "ignored" };
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    if (state.stopping === true) return { kind: "ignored" };
    const last = state.latestProgress;
    if (last !== undefined) {
      if (last.content === content) return { kind: "skipped", reason: "unchanged", waitMs: Math.max(0, last.at + PROGRESS_RELAY_INTERVAL_MS - now) };
      if (now - last.at < PROGRESS_RELAY_INTERVAL_MS) return { kind: "skipped", reason: "rate", waitMs: PROGRESS_RELAY_INTERVAL_MS - (now - last.at) };
    }
    return { kind: "relay", taskId: record.id as TaskId, content, startedAt: state.assignmentStartedAt ?? now };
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
