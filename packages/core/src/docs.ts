import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";
import type { JsonObject } from "@earendil-works/pi-durable";

const CHECKPOINT_AFTER_DELTAS = 8;
const checkpointWhen = (_value: unknown, _ops: unknown, info: { readonly deltasSinceBase: number }): boolean =>
  info.deltasSinceBase >= CHECKPOINT_AFTER_DELTAS;

export type DispositionState =
  | { kind: "filtered" }
  | { kind: "main-session"; candidates: string[]; started: string[]; delivered: string[] }
  | { kind: "ticket"; ticketId: string };

export type TriggerState = {
  received: boolean;
  source: { extension: string; instance: string };
  triggerId: string;
  threadKeys: string[];
  author: { id: string; name: string | null };
  text: string;
  receivedAt: number;
  addressed: boolean;
  raw: JsonObject;
  disposition: DispositionState | null;
  // Threads the text pointed at when it was received (the messenger's extractReferences), own Threads removed.
  references: string[];
  // Tickets this Trigger was delivered to. Records written before S4 lack the field, so readers default it to [].
  // `answers` (S5): the question ids that delivery closed; present only when the delivery named some.
  // `handback` (fan-out F2): set once this Ticket returns the Trigger, beside the delivery record it cancels; its
  // presence is the once-only guard, so a second handback for the same Ticket has nothing new to check.
  delivered: { ticketId: string; result: "delivered" | "resumed"; attached: boolean; answers?: string[]; handback?: { reason: string; at: number } }[];
  // Fan-out's terminal fact about this Trigger, written once and never cleared (F4e). A period of the Ticket fan-out
  // handed it to was handed it and then ended on its own Report, so no site may give it back to the Main Session any
  // more. It does not say a question was answered. Nothing links a Report to a delivery (`deliveries[].answers` holds
  // the question ids a delivery closed), so "the period that held it ended on its own Report" is the strongest fact
  // these records can carry. Written by the commit that records that Report (`report.ts`), for the period's delivery
  // ledger and for the Trigger its own `TicketInput.resume` carries; the seal that follows can be lost to a fault and
  // this fact must not be (F4g). Absent on a version-1 stored doc, and on every Trigger Main routed itself; absent
  // means not set.
  reported?: { ticketId: string; at: number };
};

export const TriggerDoc = defineDocFamily<TriggerState, null>({
  kind: "pivot.trigger",
  version: 2,
  scope: "session",
  family: true,
  // v1 -> v2: `reported` (F4e) did not exist yet, and absent is exactly what "no period reported on it" reads as, so a
  // v1 value needs no backfill. The function itself is what pi-durable needs to accept the older stored version at all
  // (`checkRecordVersion`): without it every Trigger written before this row throws on its next read.
  migrate: (value, fromVersion) => (fromVersion < 2 ? { ...(value as TriggerState) } : (value as TriggerState)),
  initial: () => ({
    received: false,
    source: { extension: "", instance: "" },
    triggerId: "",
    threadKeys: [],
    author: { id: "", name: null },
    text: "",
    receivedAt: 0,
    addressed: false,
    raw: {},
    disposition: null,
    references: [],
    delivered: [],
  }),
  checkpointWhen,
});

type Subscription = { ticketId: string; kind: "start" | "attached"; at: number };

export type ThreadState = {
  threadKey: string;
  extension: string;
  subscriptions: Subscription[];
  lastTriggerId: string;
};

export const THREAD_DOC_KIND = "pivot.thread";

export const ThreadDoc = defineDocFamily<ThreadState, null>({
  kind: THREAD_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ threadKey: "", extension: "", subscriptions: [], lastTriggerId: "" }),
  checkpointWhen,
});

export type ReceiptState = {
  threadKey: string;
  text: string;
  status: "pending" | "sent" | "gone";
  // Attempts started (committed before the send), not attempts that failed.
  attempts: number;
  updatedAt: number;
  createdAt: number;
  lastAttemptAt: number;
};

export const ReceiptDoc = defineDocFamily<ReceiptState, null>({
  kind: "pivot.receipt",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ threadKey: "", text: "", status: "pending", attempts: 0, updatedAt: 0, createdAt: 0, lastAttemptAt: 0 }),
  checkpointWhen,
});

export type OutboxState = { pending: string[] };

// The messageIds of Receipts still pending. Durable cannot scan a document family, so the sweeper reads this list.
export const OutboxDoc = defineDoc<OutboxState>({
  kind: "pivot.outbox",
  version: 1,
  scope: "session",
  initial: () => ({ pending: [] }),
  checkpointWhen,
});

type SourceThreadState = { after: string; at: number };

export type SourceState = {
  extension: string;
  instance: string;
  threads: Record<string, SourceThreadState>;
};

export const SOURCE_DOC_KIND = "pivot.source";

export const SourceDoc = defineDocFamily<SourceState, null>({
  kind: SOURCE_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ extension: "", instance: "", threads: {} }),
  checkpointWhen,
});

export type TicketThreadsState = {
  threads: { threadKey: string; kind: "start" | "attached"; at: number }[];
  // F3b's reverse index (fanout only): a Trigger key for every Ticket fan-out has started or finished handing over.
  // `receive.ts`'s fan-out commit pushes the key in the same commit as the Disposition that names this Ticket, before
  // `deliver` ever runs, so a crash between the two (F4b) can never leave a Disposition with no index entry; `deliver`
  // itself still mirrors the push (idempotent) for the ordinary case. Pruned by the same `releaseRecord` that clears
  // the `TicketStateDoc.deliveries` entry once one exists. Session scope, so it survives the terminal seal a faulted
  // period's task-scoped ledger does not: Recovery reads it to find what a no-Report end, or a crashed hand-over, left
  // unroutable. Absent on a version-1 stored doc (written before this row existed); `migrate` below backfills it to []
  // so every reader can trust the field is always present.
  pending: string[];
};

// Every Thread a Ticket is subscribed to, the Start Thread first. The Ticket-side twin of ThreadDoc.subscriptions.
export const TicketThreadsDoc = defineDocFamily<TicketThreadsState, null>({
  kind: "pivot.ticket-threads",
  version: 2,
  scope: "session",
  family: true,
  initial: () => ({ threads: [], pending: [] }),
  // v1 -> v2: `pending` (F3b) did not exist yet; a v1 stored value is read here exactly once, backfilled, and written
  // back at v2 by whatever commit touches the document next.
  migrate: (value, fromVersion) => (fromVersion < 2 ? { threads: (value as Partial<TicketThreadsState>).threads ?? [], pending: [] } : (value as TicketThreadsState)),
  checkpointWhen,
});

// Records written before S5 lack question, blocking and withdraw, so readers treat them as absent.
export type StoredReport = {
  state: string;
  text: string;
  evidence: string | null;
  receivedAt: number;
  question?: string | null;
  blocking?: boolean;
  withdraw?: string[];
  // True when the Report is a heartbeat from the progress tool (S10): the session is still working, so it must not count as
  // the run having answered (executor-context.ts). Absent on every other Report, and on records written before S10.
  heartbeat?: boolean;
};

// An open question. `id` is `q<seq>` with seq the reportSeq of the Report that opened it (unique across a Ticket's periods).
export type QuestionState = { id: string; text: string; blocking: boolean; seq: number; askedAt: number };

type ClosedQuestion = { id: string; text: string; at: number; by: "answer" | "withdrawn" };

export type AttentionState = { open: QuestionState[]; closed: ClosedQuestion[] };

export type TicketStateValue = {
  latestReport: StoredReport | null;
  reportSeq: number;
  // How this period ended: its own Report, or `retry`'s synthetic `dropped` result when a switch ends it so the Ticket
  // can move to another Executor. Nothing reads which: the terminal fact about the inputs a period was handed is
  // written by the Report's own commit (F4g, handback.ts's markReported), so a result this period never reported
  // writes none of it. A record stored with the `switched` flag F4f added carries a field no reader asks for.
  result: { state: "ready" | "dropped"; text: string; evidence: string | null; at: number } | null;
  assignments: number;
  // null: no question was ever asked in this period. Records written before S5 hold null and lack `idle`.
  attention: AttentionState | null;
  // Set by an `idle` Report, cleared by any other Report and by any delivery. Absent before S5, read as false.
  idle: boolean;
  // Follow-ups handed to this period's Executor, append-only (the delivery ledger). Absent before S4.
  deliveries: { key: string; threadKey: string; text: string; at: number; answers?: string[] }[];
  // reportSeq at the first submission of each submissionKey: "did this run report?" is reportSeq > submissions[key].
  submissions: Record<string, number>;
  // Set by the intent commit of a stop (S6) and never cleared: nothing new reaches the Executor or Main for this period.
  // Absent before S6, read as false.
  stopping?: boolean;
  // Retried Assignments of this period, in order (S6). `afterReportSeq` is the reportSeq the retry answered. Absent before S6.
  retries?: { number: number; at: number; text: string; afterReportSeq: number }[];
  // When this period's newest Assignment started (S10), so a heartbeat can say how long it has run. Written by the start
  // phase and by a retry. Absent on records written before the progress tool; readers fall back to the heartbeat's own time.
  assignmentStartedAt?: number;
  // The newest heartbeat the progress tool relayed: `content` is the step/detail/blocker the throttle compares (the
  // relayed text carries elapsed time, so it cannot be compared) and `at` is when it was relayed (S10). Task scope, so a
  // new period starts with no throttle memory. Absent until the first relayed heartbeat.
  latestProgress?: { content: string; at: number };
  // Set when a release (`handback` or F3's stop) cancels the Trigger whose text this period's own `TicketInput.resume`
  // carries: that text is immutable once the period was created, so `assignmentOf` reads this flag instead of the input
  // to stop a reopen or Recovery from re-handing it. Absent otherwise, read as false.
  resumeSuppressed?: boolean;
};

export const TicketStateDoc = defineDoc<TicketStateValue>({
  kind: "pivot.ticket-state",
  version: 1,
  scope: "task",
  initial: () => ({ latestReport: null, reportSeq: 0, result: null, assignments: 0, attention: null, idle: false, deliveries: [], submissions: {}, stopping: false, retries: [] }),
  checkpointWhen: () => false,
});

// The newest Assignment number a Ticket ever started, across periods (S6). A faulted period has no result, so its count of
// Assignments is unknown; this counter keeps numbers from repeating. Tickets without a retry have no record (reads 0).
export const AssignmentCountDoc = defineDocFamily<{ latest: number }, null>({
  kind: "pivot.ticket-assignments",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ latest: 0 }),
  checkpointWhen,
});
