// Read a Report through the request key assigned at acceptance, without paging Main.
import type { ReportLookup, ReportQuery } from "./api.ts";
import { CTX } from "./ctx.ts";
import { reportEntryOf } from "./entries.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";

/** Check placement and the referenced entry in one Durable transaction. */
export async function lookupReport(rt: Runtime, query: ReportQuery): Promise<ReportLookup> {
  if (typeof query?.ticketId !== "string" || !query.ticketId.trim() || !Number.isSafeInteger(query.seq) || query.seq < 1) {
    throw new CoreError("invalid_input", "lookupReport: expected a Ticket id and a positive safe integer sequence");
  }
  const { ticketId, seq } = query;
  return rt.harness.commit(async (tx): Promise<ReportLookup> => {
    const submission = await tx.submissionByRequest(rt.root.id, `report:${ticketId}:${seq}`);
    if (!submission || (submission.type !== "input" && submission.type !== "write")) return { result: "missing" };
    if (submission.status === "queued") return { result: "queued" };
    if (submission.entry === undefined) return { result: "unplaced" };

    const entry = await tx.entry(submission.entry);
    if (entry?.conversationId !== rt.root.id) return { result: "missing" };
    const fields = reportEntryOf(entry);
    if (fields?.report.ticketId !== ticketId || fields.report.seq !== seq) return { result: "missing" };
    return { result: "found", ...fields };
  }, CTX);
}
