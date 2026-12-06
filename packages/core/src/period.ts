// Creating a Ticket's Durable task and its state document: the one place that decides how a period begins, so a Resume
// (`deliver.ts`), a retry (`retry.ts`) and the first start (`create-ticket.ts`) cannot drift apart on the parts they
// share — the ownership a Ticket task is created with, the Assignment number it continues from, and the report-relay
// counter's range. What the callers differ on stays theirs: why the period began and what its Assignment reads.
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import { AssignmentCountDoc, TicketStateDoc } from "./docs.ts";
import type { Runtime } from "./runtime-context.ts";
import { resultOf, type TicketRecord } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

// A Report is relayed under `report:<ticketId>:<reportSeq>` and every period counts from its own document, so a resumed
// period starts its count in a range of its own: its first Report must not dedupe onto an earlier period's relay.
export const REPORT_SEQ_STRIDE = 1_000_000;

// The first period of a new Ticket: the task and its state document, before anything has run.
export async function createFirstPeriod(rt: Runtime, tx: Tx, ticket: TicketInput): Promise<TaskId> {
  const taskId = await tx.createTask(rt.ticketTask, ticket, {
    ownership: { kind: "conversation" },
    conversationId: rt.root.id,
    background: true,
  });
  await tx.doc(TicketStateDoc, taskId);
  return taskId;
}

// What a caller decides about the period it asks for; everything else is derived here.
export type NextPeriod = {
  // The period this one follows.
  readonly latest: TicketRecord;
  // That period's input: the facts a new period copies rather than re-derives.
  readonly previous: TicketInput;
  // How many periods the Ticket had before this one, `periodsIn(tx).length`: where this period's report range starts.
  readonly periods: number;
  // The Executor conversation the new period reuses; null when it must create one (a first period, or a retry that
  // switched Executor, whose old conversation was set up for the other profile).
  readonly lane: number | null;
  // Only a retry may switch: the Executor the next generation runs on.
  readonly executor?: string;
  // Exactly one of these says why the period began; the other stays null, which is what older records mean by absent.
  readonly resume?: TicketInput["resume"];
  readonly retry?: TicketInput["retry"];
};

// The Assignment number a new period continues from. `previous.base` counts the earlier periods; a faulted one has no
// result to count, so the durable counter (`AssignmentCountDoc`) covers it, and the larger of the two wins.
export async function baseOf(tx: Tx, previous: TicketInput, latest: TicketRecord): Promise<{ readonly base: number; readonly counter: { latest: number } }> {
  const counter = await tx.doc(AssignmentCountDoc, previous.ticketId, null);
  const earlier = resultOf(latest)?.assignments ?? 1;
  return { base: Math.max(previous.base + earlier, counter.latest), counter };
}

export async function createNextPeriod(rt: Runtime, tx: Tx, next: NextPeriod): Promise<{ readonly taskId: TaskId; readonly number: number }> {
  // Read before the first write: a transaction's table reads must all come first, and the counter is a document read
  // that also stages the family seed.
  const { base, counter } = await baseOf(tx, next.previous, next.latest);
  const input: TicketInput = {
    ...next.previous,
    ...(next.executor === undefined ? {} : { executor: next.executor }),
    prev: next.latest.id as number,
    lane: next.lane,
    base,
    resume: next.resume ?? null,
    retry: next.retry ?? null,
  };
  const taskId = await tx.createTask(rt.ticketTask, input, {
    ownership: { kind: "conversation" },
    conversationId: rt.root.id,
    background: true,
  });
  (await tx.doc(TicketStateDoc, taskId)).reportSeq = next.periods * REPORT_SEQ_STRIDE;
  // The number this period started is the newest this Ticket ever assigned, so the counter moves here, inside the commit
  // that creates the period: a caller cannot forget it, and a crash cannot leave it behind.
  counter.latest = base + 1;
  return { taskId, number: base + 1 };
}
