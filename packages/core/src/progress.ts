import { isDeepStrictEqual } from "node:util";
import type { ProgressInput, ProgressResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { report } from "./report.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, isEnded } from "./ticket-lookup.ts";

export const PROGRESS_CAP = 12;
export const PROGRESS_TEXT_MAX = 600;

/** A meaningful report of what changed, never a step update, a liveness report or a scheduled relay. */
export async function progress(rt: Runtime, input: ProgressInput): Promise<ProgressResult> {
  if (typeof input?.ticketId !== "string" || input.ticketId === "" || typeof input.text !== "string" || input.text.trim() === "") {
    throw new CoreError("invalid_input", "progress: ticketId and a non-empty text are required");
  }
  const text = input.text.trim();
  if (text.length > PROGRESS_TEXT_MAX) throw new CoreError("invalid_input", `progress: text is longer than ${PROGRESS_TEXT_MAX} characters`);
  const decision = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, input.ticketId);
    if (!record) throw new CoreError("unknown_ticket", `progress: no Ticket ${input.ticketId}`);
    if (isEnded(record)) return "ignored";
    const state = await tx.doc(TicketStateDoc, record.id);
    if (state.stopping === true || state.result !== null) return "ignored";
    const latest = state.latestReport;
    if (latest?.state === "progress" && latest.question === null && latest.interview === undefined && latest.text === text && latest.evidence === (input.evidence ?? null) && isDeepStrictEqual(latest.work, input.work)) return "repeat";
    // Keep the stored counter's old name so an open period retains its allowance after an upgrade.
    if ((state.notes ?? 0) >= PROGRESS_CAP) return "capped";
    return record.id;
  }, CTX);
  if (decision === "ignored") return { result: "ignored" };
  if (decision === "capped") return { result: "capped", cap: PROGRESS_CAP };
  if (decision === "repeat") return { result: "repeat" };
  const relayed = await report(rt, { ticketId: input.ticketId, state: "progress", text, ...(input.work ? { work: input.work } : {}), ...(input.evidence ? { evidence: input.evidence } : {}) });
  if (relayed.result !== "accepted") return { result: "ignored" };
  await rt.harness.commit(async (tx) => {
    const state = await tx.doc(TicketStateDoc, decision);
    state.notes = (state.notes ?? 0) + 1;
  }, CTX);
  return { result: "relayed", at: rt.now() };
}
