import type { TaskId } from "@earendil-works/pi-durable";
import type { NoteInput, NoteResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { noteText } from "./messages.ts";
import { report } from "./report.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, isEnded } from "./ticket-lookup.ts";

// A note is not throttled the way a heartbeat is: it exists for the moment the Executor learns something the person should
// hear, and a three-minute window would hold exactly the news that matters. What bounds it instead is a cap per period,
// high enough for a handful of real turns in a long Ticket and low enough that a session cannot turn a thread into a log.
// The text is capped too, so one note stays one thing a person reads in a few seconds.
export const NOTE_CAP = 12;
export const NOTE_MAX = 600;

type Decision =
  | { readonly kind: "relay"; readonly taskId: TaskId; readonly text: string; readonly sent: number }
  | { readonly kind: "repeat" }
  | { readonly kind: "capped"; readonly cap: number }
  | { readonly kind: "ignored" };

// The Executor Session's mid-work note (S11). It rides the Report relay the way the heartbeat does, for the same reason: a
// `progress` Report already ends nothing, records no result and asks nothing, and Main already passes Reports on in one
// thread. What it adds over `report` is that it needs no question, and over `progress` that its relay window does not apply
// and its words reach Main marked as something to tell the person, not as a sign of life.
export async function note(rt: Runtime, input: NoteInput): Promise<NoteResult> {
  if (typeof input?.ticketId !== "string" || input.ticketId === "" || typeof input.text !== "string" || input.text.trim() === "") {
    throw new CoreError("invalid_input", "note: ticketId and a non-empty text are required");
  }
  if (input.text.length > NOTE_MAX) throw new CoreError("invalid_input", `note: text is longer than ${NOTE_MAX} characters`);

  const text = noteText(input.text.trim());

  // The last note this period relayed, as the relay stored it: the same words again say nothing new, so they are refused
  // rather than relayed a second time. `report`'s own repeat check compares whole Reports, which a note never is.
  const decision = await rt.harness.commit(async (tx): Promise<Decision> => {
    const record = await findTicketIn(tx, input.ticketId);
    if (!record) throw new CoreError("unknown_ticket", `note: no Ticket ${input.ticketId}`);
    if (isEnded(record)) return { kind: "ignored" };
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    if (state.stopping === true) return { kind: "ignored" };
    const latest = state.latestReport;
    if (latest?.note === true && latest.text === text) return { kind: "repeat" };
    const sent = state.notes ?? 0;
    if (sent >= NOTE_CAP) return { kind: "capped", cap: NOTE_CAP };
    return { kind: "relay", taskId: record.id as TaskId, text, sent };
  }, CTX);

  if (decision.kind === "repeat") return { result: "repeat" };
  if (decision.kind === "capped") return { result: "capped", cap: decision.cap };
  if (decision.kind === "ignored") return { result: "ignored" };

  const now = rt.now();
  const relayed = await report(rt, { ticketId: input.ticketId, state: "progress", note: true, text: decision.text });
  if (relayed.result !== "accepted") return { result: "ignored" };
  // After the relay, never before it: a crash in between can spend one note of the cap twice, but no note that reached the
  // Main Session is ever forgotten by the count.
  await rt.harness.commit(async (tx) => {
    (await tx.doc(TicketStateDoc, decision.taskId)).notes = decision.sent + 1;
  }, CTX);
  return { result: "relayed", at: now };
}
