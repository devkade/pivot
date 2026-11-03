import type { TaskId } from "@earendil-works/pi-durable";
import type { Report, ReportState } from "@pivot/plugin-sdk";
import type { ReportResult, TicketStage } from "./api.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";
import { checkpointOf, findTicketIn, inputOf, isEnded, stageOf } from "./ticket-lookup.ts";

const STATES: ReadonlySet<string> = new Set<ReportState>(["progress", "idle", "ready", "blocked", "failed", "dropped"]);

type Committed = { readonly kind: "accepted" | "ignored"; readonly stage: TicketStage; readonly latch?: number };

export async function report(rt: Runtime, input: Report): Promise<ReportResult> {
  if (
    typeof input?.ticketId !== "string" ||
    input.ticketId === "" ||
    !STATES.has(input.state) ||
    typeof input.text !== "string" ||
    (input.evidence !== undefined && typeof input.evidence !== "string")
  ) {
    throw new CoreError("invalid_input", "report: ticketId, a known state and text are required");
  }
  const evidence = input.evidence ?? null;
  const ready = input.state === "ready";

  await rt.failpoint("report.before-commit");
  const committed = await rt.harness.commit(async (tx): Promise<Committed> => {
    const record = await findTicketIn(tx, input.ticketId);
    if (!record) throw new CoreError("unknown_ticket", `report: no Ticket ${input.ticketId}`);
    if (isEnded(record)) return { kind: "ignored", stage: stageOf(record, false) };

    const checkpoint = checkpointOf(record);
    const latch = checkpoint?.phase === "settle" ? checkpoint.latch : undefined;
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    if (state.result !== null) return { kind: "ignored", stage: "completed", latch };
    const latest = state.latestReport;
    if (latest !== null && latest.state === input.state && latest.text === input.text && latest.evidence === evidence) {
      return { kind: "ignored", stage: "open" };
    }

    const now = rt.now();
    const seq = state.reportSeq + 1;
    state.reportSeq = seq;
    state.latestReport = { state: input.state, text: input.text, evidence, receivedAt: now };
    if (ready) state.result = { text: input.text, evidence, at: now };

    const startThread = inputOf(record).startThread;
    await rt.root.submit(tx, {
      type: "input",
      content: [
        `[report ticket ${input.ticketId}] state: ${input.state}; reply in thread ${startThread}`,
        input.text,
        ...(evidence === null ? [] : [`evidence: ${evidence}`]),
      ].join("\n"),
      requestId: `report:${input.ticketId}:${seq}`,
      whenBusy: "followUp",
      entry: {
        kind: "pivot.report",
        data: { ticketId: input.ticketId, state: input.state, text: input.text, evidence, seq, startThread },
      },
    });
    return { kind: "accepted", stage: ready ? "completed" : "open", latch: ready ? latch : undefined };
  }, CTX);

  if (committed.kind === "accepted" && committed.latch !== undefined) await rt.failpoint("report.after-commit");
  if (committed.latch !== undefined) await rt.harness.abortTask(committed.latch as TaskId, CTX);
  return { result: committed.kind, stage: committed.stage };
}
