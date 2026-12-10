import type { TaskId } from "@earendil-works/pi-durable";
import { threadKey as makeThreadKey } from "@pivot/extension-api";
import type { TicketView } from "./api.ts";
import { questionViews, statusOf } from "./attention.ts";
import { CTX } from "./ctx.ts";
import { ReceiptDoc, TicketRecordDoc, TicketStateDoc, TicketThreadsDoc, TriggerDoc } from "./docs.ts";
import { openingMessageId, triggerKeyOf } from "./ids.ts";
import { titleOf } from "./messages.ts";
import { readReportPicture } from "./report-picture.ts";
import type { ReadRuntime } from "./runtime-context.ts";
import { displayIdOf, slugOfTicket } from "./slug.ts";
import { endedOf, inputOf, isEnded, resultOf, stageOf, type TicketRecord } from "./ticket-lookup.ts";

// Main's additions to one delivery, as read_tickets shows them; undefined when it added nothing.
function toldOf(entry: { readonly context?: string; readonly pointsAt?: string }, at: number): TicketView["deliveryContext"] {
  if (entry.context === undefined && entry.pointsAt === undefined) return undefined;
  return { ...(entry.context === undefined ? {} : { context: entry.context }), ...(entry.pointsAt === undefined ? {} : { pointsAt: entry.pointsAt }), at };
}

// What Main last told this period's Executor beside the person's words: the newest delivery that carried it. The caller
// falls back to the resume that opened the period.
function latestToldOf(deliveries: readonly { readonly context?: string; readonly pointsAt?: string; readonly at: number }[] | undefined): TicketView["deliveryContext"] {
  const told = [...(deliveries ?? [])].reverse().find((entry) => entry.context !== undefined || entry.pointsAt !== undefined);
  return told ? toldOf(told, told.at) : undefined;
}

// `generations` comes from the same record read that named `record`, so a view never pairs an ended generation with a
// count a later one moved.
export async function ticketView(rt: ReadRuntime, record: TicketRecord, generations: number): Promise<TicketView> {
  const input = inputOf(record);
  const recordDoc = await rt.harness.snapshot(TicketRecordDoc, input.ticketId, CTX);
  const attached = await rt.harness.snapshot(TicketThreadsDoc, input.ticketId, CTX);
  const startedAt = (await rt.harness.snapshot(TriggerDoc, triggerKeyOf(input.source, input.triggerId), CTX))?.receivedAt ?? 0;
  const resumedAt = input.resume ? ((await rt.harness.snapshot(TriggerDoc, triggerKeyOf(input.resume.source, input.resume.triggerId), CTX))?.receivedAt ?? 0) : 0;
  const known = [startedAt, resumedAt, ...(attached?.threads.map((thread) => thread.at) ?? [])];
  const resumeContext = input.resume ? toldOf(input.resume, resumedAt) : undefined;
  const base = {
    ticketId: input.ticketId,
    displayId: displayIdOf(input.ticketId, slugOfTicket(input)),
    start: { source: { ...input.source }, triggerId: input.triggerId, index: input.index },
    startThread: makeThreadKey(input.startThread),
    ...(attached?.openingAt === undefined ? {} : { openingAt: attached.openingAt }),
    ...(attached?.openingAfter === undefined ? {} : { openingAfter: attached.openingAfter }),
    ...(attached?.openingAt !== undefined && (await rt.harness.snapshot(ReceiptDoc, openingMessageId(input.ticketId), CTX))?.status === "sent"
      ? { openingFallbackSent: true }
      : {}),
    threads: attached && attached.threads.length > 0 ? attached.threads.map((thread) => makeThreadKey(thread.threadKey)) : [makeThreadKey(input.startThread)],
    brief: input.brief,
    title: titleOf(input.brief),
    startedAt,
    ...(recordDoc?.workingDir === undefined || recordDoc.workingDir === "" ? {} : { workingDir: recordDoc.workingDir }),
    ...(recordDoc?.plan === undefined ? {} : { plan: recordDoc.plan }),
    ...(recordDoc?.planProposal === undefined ? {} : { planProposal: recordDoc.planProposal }),
    ...(recordDoc?.planJudgements === undefined ? {} : { planJudgements: recordDoc.planJudgements }),
  };

  if (isEnded(record)) {
    const result = resultOf(record);
    const status = (recordDoc?.heldDeliveries?.length ?? 0) === 0 ? statusOf(endedOf(record), null) : "attention";
    if (result === undefined) return { ...base, ...(resumeContext === undefined ? {} : { deliveryContext: resumeContext }), updatedAt: Math.max(...known), stage: stageOf(record, null), status, questions: [], assignments: generations };
    const evidence = result.evidence === null ? {} : { evidence: result.evidence };
    return {
      ...base,
      ...(resumeContext === undefined ? {} : { deliveryContext: resumeContext }),
      updatedAt: Math.max(...known, result.endedAt),
      stage: stageOf(record, null),
      status,
      questions: [],
      assignments: generations,
      // Everything from the one ending record: its text, times and place. `receivedAt` is when the Report was accepted,
      // not when the period sealed, so it names the same moment the Main entry carries.
      latestReport: { ticketId: input.ticketId, state: result.state, text: result.text, ...evidence, receivedAt: result.receivedAt ?? result.endedAt, ...(result.seq === undefined ? {} : { seq: result.seq }) },
      outcome: {
        state: result.state,
        text: result.text,
        ...evidence,
        endedAt: result.endedAt,
        ...(result.unchecked === undefined ? {} : { unchecked: result.unchecked }),
        ...(result.unverified === undefined ? {} : { unverified: result.unverified }),
      },
    };
  }

  const doc = await rt.harness.snapshot(TicketStateDoc, record.id as TaskId, CTX);
  const latest = doc?.latestReport;
  const picture = readReportPicture(latest?.picture);
  const result = doc?.result;
  const activity = [
    ...known,
    ...(latest ? [latest.receivedAt] : []),
    ...(result ? [result.at] : []),
    ...(doc?.deliveries ?? []).map((entry) => entry.at),
    ...(doc?.attention?.open ?? []).map((question) => question.askedAt),
  ];
  const deliveryContext = latestToldOf(doc?.deliveries) ?? resumeContext;
  return {
    ...base,
    updatedAt: Math.max(...activity),
    ...(deliveryContext === undefined ? {} : { deliveryContext }),
    stage: stageOf(record, result ?? null),
    status: statusOf(undefined, doc),
    questions: result ? [] : questionViews(doc),
    assignments: generations,
    ...(latest
      ? {
          latestReport: {
            ticketId: input.ticketId,
            state: latest.state as TicketView["latestReport"] extends infer R ? (R extends { state: infer S } ? S : never) : never,
            text: latest.text,
            ...(latest.evidence === null ? {} : { evidence: latest.evidence }),
            ...(picture === undefined ? {} : { picture }),
            receivedAt: latest.receivedAt,
            ...(latest.seq === undefined ? {} : { seq: latest.seq }),
          },
        }
      : {}),
    ...(result
      ? {
          outcome: {
            state: result.state ?? ("ready" as const),
            text: result.text,
            ...(result.evidence === null ? {} : { evidence: result.evidence }),
            endedAt: result.at,
            ...(result.unchecked === undefined ? {} : { unchecked: result.unchecked }),
            ...(result.unverified === undefined ? {} : { unverified: result.unverified }),
          },
        }
      : {}),
  };
}
