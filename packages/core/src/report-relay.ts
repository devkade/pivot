import type { JsonObject, Tx } from "@earendil-works/pi-durable";
import type { Report } from "@pivot/extension-api";
import { endingOf, type ReportEffect, statusOf } from "./attention.ts";
import { TicketThreadsDoc, type TicketStateValue } from "./docs.ts";
import { answerHow, NOTE_MARK, titleOf } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";
import { displayIdOf, slugOfTicket } from "./slug.ts";
import { inputOf, type TicketRecord } from "./ticket-lookup.ts";

type RelayInput = Pick<Report, "ticketId" | "state" | "text" | "blocking"> & {
  readonly question?: string | null;
  readonly heartbeat?: boolean;
  readonly note?: boolean;
};

type RelayFields = {
  readonly evidence: string | null;
  readonly picture: JsonObject | undefined;
  readonly surface: JsonObject | undefined;
  readonly interviewSurface: JsonObject | undefined;
  readonly seq: number;
  readonly at: number;
};

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

// Both immediate and judged Reports use the same destinations and stored entry. A progress notice stays in the Ticket's
// own threads; a Report that answers also reaches the latest follow-up, even when that thread was not attached.
export async function relayReport(rt: Runtime, tx: Tx, record: TicketRecord, input: RelayInput, fields: RelayFields, effect: ReportEffect, state: Readonly<TicketStateValue>): Promise<void> {
  const ticket = inputOf(record);
  const startThread = ticket.startThread;
  const threads = (await tx.doc(TicketThreadsDoc, input.ticketId, null)).threads;
  const attached = threads.filter((thread) => thread.kind === "attached").map((thread) => thread.threadKey);
  const latestMessage = input.state === "progress" ? undefined : state.deliveries?.at(-1)?.threadKey ?? ticket.resume?.threadKey;
  const replyThreads = [startThread, ...attached, ...(latestMessage === undefined ? [] : [latestMessage])];
  const threadsLine = [
    `threads: start ${startThread}`,
    ...(attached.length > 0 ? [`attached ${attached.join(", ")}`] : []),
    ...(latestMessage === undefined ? [] : [`latest message from ${latestMessage}`]),
  ].join("; ");
  const questionLines = endingOf(input.state) === undefined
    ? [
        ...[...effect.openedQuestions, ...(state.attention?.open ?? []).filter((item) => effect.escalated.includes(item.id))].map(
          (item) => `question ${item.id} (${item.blocking ? "blocking" : "non-blocking"}): ${oneLine(item.text)}`,
        ),
        ...effect.withdrawn.map((item) => `question ${item.id} withdrawn: ${oneLine(item.text)}`),
      ]
    : [];
  await rt.root.admit(tx, {
    type: "input",
    content: [
      `[report ticket ${displayIdOf(input.ticketId, slugOfTicket(ticket))}] state: ${input.state}${input.note === true ? NOTE_MARK : ""}; ${answerHow(startThread, rt.channel(ticket.source.entry) !== undefined)}`,
      input.text,
      ...(fields.evidence === null ? [] : [`evidence: ${fields.evidence}`]),
      ...questionLines,
      `status: ${statusOf(undefined, state)}`,
      `title: ${titleOf(ticket.brief)}`,
      threadsLine,
    ].join("\n"),
    requestId: `report:${input.ticketId}:${fields.seq}`,
    whenBusy: "followUp",
    onAbort: "keep",
    entry: {
      kind: "pivot.report",
      // These facts outlive the task-scoped state: routes, surfaces and question changes must survive Main's queue.
      data: {
        ticketId: input.ticketId,
        state: input.state,
        text: input.text,
        evidence: fields.evidence,
        seq: fields.seq,
        startThread,
        replyThreads,
        at: fields.at,
        ...(fields.surface === undefined ? {} : { surface: fields.surface }),
        ...(fields.interviewSurface === undefined ? {} : { interview: fields.interviewSurface }),
        ...(fields.picture === undefined ? {} : { picture: fields.picture }),
        question: input.question?.trim() ?? null,
        blocking: input.blocking === true,
        ...(effect.opened === undefined ? {} : { opened: effect.opened.id }),
        ...(effect.openedQuestions.length < 2 ? {} : { openedQuestions: effect.openedQuestions.map((item) => item.id) }),
        ...(effect.escalated.length === 0 ? {} : { escalated: [...effect.escalated] }),
        ...(effect.withdrawn.length === 0 ? {} : { withdrawn: effect.withdrawn.map((item) => item.id) }),
        open: (state.attention?.open ?? []).map((item) => ({ id: item.id, blocking: item.blocking })),
        ...(input.heartbeat === true ? { heartbeat: true } : {}),
        ...(input.note === true ? { note: true } : {}),
      },
    },
  });
}
