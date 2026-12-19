import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { ReportHistory } from "./completion.ts";
import type { EntryId, InterviewOption, QuestionContext, ReportState, ReportWork } from "@pivot/extension-api";
import type { InboxHow, InboxReportRef } from "./api.ts";

// The Reports that end a Ticket's period.
export type EndingState = "ready" | "dropped" | "failed";

const CHECKPOINT_AFTER_DELTAS = 8;
const checkpointWhen = (_value: unknown, _ops: unknown, info: { readonly deltasSinceBase: number }): boolean =>
  info.deltasSinceBase >= CHECKPOINT_AFTER_DELTAS;

export type DispositionState =
  | { kind: "filtered" }
  | { kind: "main-session"; candidates: string[]; started: string[]; delivered: string[] }
  // The user typed into this Ticket's Executor (`receive`'s `deliverTo`); Main never saw the Trigger as a message to route.
  | { kind: "ticket"; ticketId: string }
  // A person's `/clear`: Main's context started over instead of the Trigger reaching it (clear.ts).
  | { kind: "cleared" };

// What one Trigger said about the message it replied to, as `ReplyTarget` carried it. `entryId` is the id of a stored entry
// of Main's conversation (the integer before any `.` of a `ConversationEntry.id`), not a `SourceInstance` entry key: absent
// when the reply named none, and on rows written before the field existed (no migration: absent reads as no entry named).
export type ReplyState = { messageId: string; entryId?: number; author: { id: string; name: string | null } | null; text: string | null; fromPivot: boolean };

export type TriggerState = {
  received: boolean;
  source: { entry: EntryId };
  triggerId: string;
  threadKeys: string[];
  author: { id: string; name: string | null };
  text: string;
  receivedAt: number;
  addressed: boolean;
  // Whether the Trigger may start a Ticket (`create_ticket`): what its Source said (`Trigger.mayStart`). Absent on a
  // person's own message, which always may, and on every record written before the field existed.
  mayStart?: boolean;
  raw: JsonObject;
  disposition: DispositionState | null;
  // Threads the text pointed at when it was received (the trigger's references), own Threads removed.
  references: string[];
  // The message the Trigger replied to (`Trigger.replyTo`). Absent on a plain message and on every record written before
  // the field existed, which read as a plain message: no migration is needed.
  replyTo?: ReplyState;
  // The images the message carried, by ref: the bytes are in the attachment family, and a routing document never holds
  // them. Absent on a message without images, on a Trigger filed as filtered (nothing reads it, so nothing was stored),
  // and on every record written before the field existed.
  images?: ImageState[];
  // Tickets this Trigger was delivered to. Records written before S4 lack the field, so readers default it to [].
  // `answers` (S5): the question ids that delivery closed; present only when the delivery named some.
  // `context`/`pointsAt`: what Main told the Executor beside the person's words (its reading, and the triggerRef of the
  // earlier message it quoted); absent when Main added nothing and on every record written before the fields existed.
  // `at`: when the hand-over was committed; the Ticket's own delivery ledger goes with its period, this one is kept.
  // Absent on records written before the field existed.
  delivered: { ticketId: string; result: "delivered" | "resumed"; attached: boolean; at?: number; answers?: string[]; context?: string; pointsAt?: string }[];
  // The receive span's propagation carrier, for the answer's send-span link (#1). Absent without propagation, on old rows.
  trace?: Record<string, string>;
  // The submission this Trigger's message was admitted as in Main's conversation, so a person can take a message back while
  // it is still queued (`withdraw.ts`). Absent on records written before this field, on a message Main never took, and on a
  // Trigger that went to a Ticket instead.
  mainSubmissionId?: number;
  // The person withdrew the message before Main placed it. A retry (a reconnect catching up, a duplicate call) must not
  // admit it again, so the admission reads this first.
  withdrawn?: true;
  // #693: an automatic notice (a Watchdog's) is never a person's explicit approval, whatever its text says.
  automatic?: true;
  // #306/#693: Main's open questions at the moment this message was admitted: the ids it named (and so closed), the ids
  // that were open, and whether it was ambiguous (named none while more than one was open). Approval validation reads
  // this record, never the model's context, so an ambiguous reply cannot become an approval.
  mainQuestions?: { answered: string[]; open: string[]; ambiguous: boolean };
};

export const TriggerDoc = defineDocFamily<TriggerState, null>({
  kind: "pivot.trigger",
  version: 2,
  scope: "session",
  family: true,
  // v2 added the fan-out experiment's `reported`, which this version no longer writes or reads. The function is what
  // pi-durable needs to accept a stored v1 document at all (`checkRecordVersion`).
  migrate: (value) => ({ ...(value as TriggerState) }),
  initial: () => ({
    received: false,
    source: { entry: "" as EntryId },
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

/**
 * The ref metadata a document keeps of one image, as `ImageRef` carries it. A plain object type rather than the
 * interface: a document value must satisfy Durable's `JsonValue`, and an interface has no implicit index signature.
 */
export type ImageState = { ref: string; mimeType: string; base64Length: number; width: number; height: number };

/**
 * One entry of a period's delivery ledger: a message the Executor has to read, kept until it has. `key` names the message
 * (a Trigger's, an inbox note's, or `job:<id>` for one job's end) and dedupes a repeat of the same hand-over.
 *
 * A job's end that arrives while the earlier job's end is still waiting for the Executor's next boundary is delivered in
 * the later one's message (#704): the earlier entry keeps its own text and key, `absorbedInto` names the entry that
 * carries it, and that entry's `prev` walks back through the ones it carries. A job's end is recorded `handed: false`
 * and set `handed: true` before it goes to the Executor, so a later job's end can tell an entry nobody was given yet from
 * one the Executor may already hold. An entry with no `handed` at all was recorded before this field existed and is
 * never folded: nothing can say whether its Executor has it.
 */
export type DeliveryLedgerEntry = {
  key: string;
  threadKey: string;
  text: string;
  images?: ImageState[];
  at: number;
  answers?: string[];
  context?: string;
  pointsAt?: string;
  // Set when Main wrote the entry itself (`deliver`'s `note`, #692): the text is Main's message to the Executor, not a
  // person's that a Trigger carried. Absent on every delivery a Trigger made.
  main?: true;
  whenBusy?: "steer" | "followUp";
  submissionId?: number;
  cancelled?: true;
  /** Whether the entry has gone to the Executor extension: `false` when a job's end was recorded, `true` before its hand-over. */
  handed?: boolean;
  /** The earlier entry whose text this entry's delivery also carries. */
  prev?: string;
  /** The entry whose delivery carries this one's text instead of it being handed over on its own. */
  absorbedInto?: string;
};

/**
 * One image a person sent, kept under the hash of its prepared bytes. This is the only place the bytes live: a Trigger's
 * record, Main's entry data and a Ticket's ledger carry the ref instead, because every routing read (`receive`,
 * `deliver`, `create_ticket`) would otherwise load megabytes. One image sent twice is one document, and a document is
 * immutable once written, so a later reader (an Executor's handoff, the console's thumbnail) gets the same bytes the
 * model was given. Nothing sweeps it yet: a conversation's Entries are the truth and are never deleted, so the refs a
 * person's history holds stay valid (the retention decision, `docs/architecture/overview.md`).
 */
export type AttachmentState = {
  // "" on a document nobody wrote: a family read of an unknown id creates the seed, so this is how absence reads.
  ref: string;
  mimeType: string;
  // Standard base64 of the prepared bytes.
  data: string;
  // Its length, so a reader can size a placeholder without touching the bytes.
  base64Length: number;
  // Pixels, read from the image's own header when it was stored.
  width: number;
  height: number;
  createdAt: number;
};

export const ATTACHMENT_DOC_KIND = "pivot.attachment";

export const AttachmentDoc = defineDocFamily<AttachmentState, null>({
  kind: ATTACHMENT_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ ref: "", mimeType: "", data: "", base64Length: 0, width: 0, height: 0, createdAt: 0 }),
  checkpointWhen,
});

export type ThreadState = {
  threadKey: string;
  entry: EntryId;
  // The entry that answers in this Thread, when it differs from `entry` (issue 05): who took a Thread and who may
  // answer in it are separate facts. Absent on every row written before this field existed and on a Thread that
  // never diverged, which is why `threadChannelOf` below reads an absent value as `entry`: no migration is needed.
  channel?: EntryId;
  subscriptions: Subscription[];
  lastTriggerId: string;
  // That Trigger's Source when another Source posted into the Thread; absent (older rows) reads as `entry`.
  lastTriggerEntry?: EntryId;
  // Actual time and order of the newest confirmed Pivot post, not when a retry confirmed it.
  lastMessageAt?: number;
  lastMessageOrder?: string;
  // Absent for threads that did not need a durable platform open, including pre-upgrade threads.
  opening?: "pending" | "ready" | "failed";
};

export const THREAD_DOC_KIND = "pivot.thread";

export const ThreadDoc = defineDocFamily<ThreadState, null>({
  kind: THREAD_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ threadKey: "", entry: "" as EntryId, subscriptions: [], lastTriggerId: "" }),
  checkpointWhen,
});

// The entry a Channel lookup should use for this Thread: its own recorded answerer, else the entry that took it. The
// single place this fallback is decided, so every reader (reply, outbox, deliver, recovery, status) agrees.
export function threadChannelOf(thread: Pick<ThreadState, "entry" | "channel">): EntryId {
  return thread.channel ?? thread.entry;
}

export type ReceiptState = {
  threadKey: string;
  text: string;
  // `failed`: no attempt will be made again (OUTBOX_MAX_ATTEMPTS); nothing in this Receipt will ever reach the Thread.
  status: "pending" | "sent" | "gone" | "failed";
  // Attempts started (committed before the send), not attempts that failed.
  attempts: number;
  updatedAt: number;
  createdAt: number;
  lastAttemptAt: number;
  // When the first attempt began. Any attempt may have posted (a send that failed cannot tell a lookup that failed
  // before posting from a piece that landed), so nothing of this Receipt on the platform is older than this, and the
  // Channel measures its doubt from it, not from lastAttemptAt, which every attempt moves. Absent before the first
  // attempt and on rows written before this field existed (no migration: the next attempt takes lastAttemptAt).
  firstAttemptAt?: number;
  // Why the last send failed, as the Channel worded it. Absent on a Receipt that never failed, and on rows written
  // before this field existed (no migration: absent reads as "no error recorded").
  lastError?: string;
  // The first fallback attempt settled; do not emit another opening event on a retry.
  openingDispatched?: boolean;
  // Last platform post observed at opening. Null means known empty; absent means unknown.
  openingAfter?: string | null;
  // What this answers (#1): the Thread's newest Trigger at `reply` (`<entry>:<triggerId>`), its receive span carrier, and
  // the reply's idempotency key (Main's `reply` tool: `tool:<taskId>:<callId>`, its tool call). Absent on openings, old rows.
  triggerRef?: string;
  trace?: Record<string, string>;
  key?: string;
  // A person closed this `failed` Receipt (`dismissReceipt`): when and who. Absent on every other Receipt.
  dismissedAt?: number;
  dismissedBy?: string;
};

export const ReceiptDoc = defineDocFamily<ReceiptState, null>({
  kind: "pivot.receipt",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ threadKey: "", text: "", status: "pending", attempts: 0, updatedAt: 0, createdAt: 0, lastAttemptAt: 0 }),
  checkpointWhen,
});

type OutboxState = {
  pending: string[];
  failed?: string[];
  // The opening lines of Tickets whose Thread has not been heard from yet (`create-ticket.ts` writes one per new Ticket).
  // Not pending: nothing sends them unless the sweeper asks, OPEN_NOTICE_DELAY_MS after the Ticket opened, and finds the
  // Thread still silent. Main's own reply ends one `gone` instead, so the normal path posts nothing on the core's behalf.
  opening?: string[];
};

// The messageIds of Receipts still pending. Durable cannot scan a document family, so the sweeper reads this list. The
// newest `failed` Receipts are listed beside it: they are never attempted again, but the health board has to be able to
// show an answer that never arrived (a family cannot be scanned for it either). Old ones fall off: the board is the
// present, and a person reads about a lost answer while it still matters.
export const OUTBOX_FAILED_KEPT = 5;

export const OutboxDoc = defineDoc<OutboxState>({
  kind: "pivot.outbox",
  version: 1,
  scope: "session",
  initial: () => ({ pending: [], failed: [], opening: [] }),
  checkpointWhen,
});

type SourceThreadState = { after: string; at: number };

export type SourceState = {
  entry: EntryId;
  threads: Record<string, SourceThreadState>;
};

export const SOURCE_DOC_KIND = "pivot.source";

export const SourceDoc = defineDocFamily<SourceState, null>({
  kind: SOURCE_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ entry: "" as EntryId, threads: {} }),
  checkpointWhen,
});

/** The document kind of one extension entry's stored state (C1). */
export const EXTENSION_STATE_DOC_KIND = "pivot.extension-state";

/**
 * One extension entry's durable state (C1): every key it committed, in one document, because the store's limit is the
 * entry's and a commit has to measure all of its keys together. The core never reads inside a value: it is the
 * extension's JSON, written back as it was committed, so a field the extension adds needs no change here (the extension's
 * own `version` inside its value carries its migration rules).
 */
export type ExtensionStateDocValue = {
  // "" on a document nobody wrote: a family read of an unknown id creates the seed, so this is how absence reads.
  entry: EntryId;
  // The format this document was written in (extension-api's `STORE_FORMAT`); 0 on a seed nobody committed to. Only a
  // successful commit creates the record: a read leaves no document behind.
  format: number;
  // The extension's values by key. Empty until the first commit.
  values: Record<string, JsonObject>;
};

/** One extension entry's whole store: the core writes it back unread (C1). */
export const ExtensionStateDoc = defineDocFamily<ExtensionStateDocValue, null>({
  kind: EXTENSION_STATE_DOC_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ entry: "" as EntryId, format: 0, values: {} }),
  checkpointWhen,
});

export type TicketThreadsState = {
  threads: { threadKey: string; kind: "start" | "attached"; at: number }[];
  // Set only for Tickets that opened with an answer channel, using the start subscription's timestamp.
  openingAt?: number;
  openingAfter?: string | null;
};

// Every Thread a Ticket is subscribed to, the Start Thread first. The Ticket-side twin of ThreadDoc.subscriptions.
export const TicketThreadsDoc = defineDocFamily<TicketThreadsState, null>({
  kind: "pivot.ticket-threads",
  version: 2,
  scope: "session",
  family: true,
  initial: () => ({ threads: [] }),
  // v2 added the fan-out experiment's `pending` index, which this version no longer writes or reads: a stored value of
  // either version is read down to the Threads alone, and the next commit that touches the document writes it back so.
  migrate: (value) => ({ threads: (value as Partial<TicketThreadsState>).threads ?? [] }),
  checkpointWhen,
});

// Records written before S5 lack question, blocking and withdraw, so readers treat them as absent.
export type StoredReport = {
  work?: ReportWork;
  context?: QuestionContext;
  state: string;
  text: string;
  evidence: string | null;
  receivedAt: number;
  // The Report's place in the Ticket's report count, written in the commit that accepted it. Absent on a Report
  // recorded before the count was stored here; a reader then has no sequence and matches by the accept time alone.
  seq?: number;
  question?: string | null;
  blocking?: boolean;
  withdraw?: string[];
  // The evidence the Console draws beside the summary, as stored JSON (the core validated it before writing). Absent on
  // a Report that carries none, and on records written before Report pictures existed.
  picture?: JsonObject;
  // The show-me parts as the Executor sent them, kept so a repeat is recognised without lowering a new surface. Absent
  // on a Report with no parts.
  parts?: JsonObject;
  // The ordered body blocks as the Executor sent them, kept for the same repeat check as `parts`. Absent on a Report that
  // carried no body.
  body?: JsonObject;
  // The interview as the Executor sent it, kept for the same repeat check as `parts`.
  interview?: JsonObject;
  // Legacy heartbeat mark, retained for stored history. New progress Reports set neither kind flag.
  heartbeat?: boolean;
  // Legacy news mark. Readers normalize it to the same kind as an unmarked progress Report.
  note?: boolean;
};

// An open question. `id` is `q<seq>` with seq the reportSeq of the Report that opened it (unique across a Ticket's
// periods); a later question of the same multi-question interview adds `.<n>`. `options`, `input` and `interviewId` are
// absent on a plain text question and on records written before Interviews existed.
export type QuestionState = {
  id: string;
  text: string;
  blocking: boolean;
  seq: number;
  askedAt: number;
  kind?: "choice" | "text";
  /** The canonical card number of a text question (options carry their own `number`). */
  number?: number;
  context?: QuestionContext;
  options?: Omit<InterviewOption, "preview">[];
  input?: "short" | "long" | "number" | "date";
  interviewId?: string;
  // The latest Report carrying this question's answer surface; absent on older records, where `seq` is its origin.
  surfaceSeq?: number;
};

/** A question that closed: when, and whether a person's answer or Main's own withdrawal closed it. */
export type ClosedQuestion = {
  id: string;
  text: string;
  at: number;
  by: "answer" | "withdrawn";
  // The message that answered it by id (`receive`), when one did: approval validation proves the source answered this
  // question instead of trusting Main's memory. Absent on a withdrawal and on an answer recorded through `ask answered`.
  byTriggerRef?: string;
};

export type AttentionState = { open: QuestionState[]; closed: ClosedQuestion[] };

/**
 * Main's own questions to the person (#306): one session document, because Main is one conversation. Each record keeps
 * the Ticket question's shape; its id is `m<seq>`, a namespace no Ticket's
 * `q<seq>` shares. `seq` counts the questions Main has asked, so an id is never given twice. Its records outlive a Main
 * compaction or `/clear`, which only touch what the model's context holds.
 */
export type MainQuestionsState = AttentionState & {
  seq: number;
  // The tool calls that already asked questions, by their `<taskId>:<callId>`, with the ids each opened: a replayed call
  // opens nothing twice and appends no second entry. Absent before the first ask.
  done?: Record<string, string[]>;
  /** Only the latest ask batch can be a numbered card. */
  cardThread?: string;
};

/** The document kind of Main's own questions to the person (#306). */
export const MAIN_QUESTIONS_DOC_KIND = "pivot.main-questions";

/** Main's own questions to the person (#306): one session document, read by the core, an entry and nowhere else. */
export const MainQuestionsDoc = defineDoc<MainQuestionsState>({
  kind: MAIN_QUESTIONS_DOC_KIND,
  version: 1,
  scope: "session",
  initial: () => ({ seq: 0, open: [], closed: [] }),
  checkpointWhen: () => false,
});

/** Where a pending decision or approval came from: a Main question, a person's message, a Ticket Report, or Main itself. */
export type DecisionSourceState =
  | { kind: "question"; questionId: string }
  | { kind: "message"; triggerRef: string; threadKey?: string }
  | { kind: "ticket"; ticketId: string; reportSeq?: number }
  | { kind: "main" };

/**
 * What a decision or approval covers, as compared at use: the action kind and exact target (or `*` when the person
 * approved every target of this action), with an optional destination/qualifier that must also match.
 */
export type DecisionScopeState = { kind: string; target: string; into?: string };

/**
 * One pending request in the decision ledger (#693). It is a request, never an approval: `pending` waits on a person,
 * `answered` means its linked question closed (Main still has to record the explicit approval or denial), `approved`,
 * `denied`, `withdrawn` and `revoked` are terminal. The source, scope, resulting action and every transition stay durable.
 */
export type PendingDecisionRecord = {
  id: string;
  source: DecisionSourceState;
  scope: DecisionScopeState;
  resultingAction: string;
  state: "pending" | "answered" | "approved" | "denied" | "withdrawn" | "revoked";
  questionId?: string;
  grant?: string[];
  askedAt: number;
  updatedAt: number;
  answeredAt?: number;
  answeredBy?: string;
  closedAt?: number;
  approvalId?: string;
  reason?: string;
};

/** One explicit, scoped approval (#693): `active` covers its scope until used or revoked. */
export type ApprovalRecord = {
  id: string;
  source: DecisionSourceState;
  scope: DecisionScopeState;
  resultingAction: string;
  state: "active" | "used" | "revoked";
  quote: string;
  grantedAt: number;
  updatedAt: number;
  questionId?: string;
  decisionId?: string;
  standing?: true;
  usedAt?: number;
  usedFor?: string;
  uses?: { at: number; scope: DecisionScopeState; resultingAction: string }[];
  revokedAt?: number;
  revokeReason?: string;
};

/** Main's durable decision ledger (#693): pending requests and explicit approvals in one session document. */
export type DecisionsState = {
  seq: number;
  approvalSeq: number;
  decisions: PendingDecisionRecord[];
  approvals: ApprovalRecord[];
  // A relay is revocable until Durable places it. Keep the original binding across a restart.
  replies?: { decisionId: string; triggerKey: string; triggerRef: string; optionKey?: string }[];
  // Tool calls that already recorded a request or approval, by `<taskId>:<callId>`, with the id each made: a replay
  // changes nothing and appends no second entry.
  done?: Record<string, string>;
};

/** The document kind of Main's durable decision ledger (#693). */
export const DECISIONS_DOC_KIND = "pivot.decisions";

/** Main's decision ledger (#693), session scope so a compaction, `/clear` or restart never removes it. */
export const DecisionsDoc = defineDoc<DecisionsState>({
  kind: DECISIONS_DOC_KIND,
  version: 1,
  scope: "session",
  initial: () => ({ seq: 0, approvalSeq: 0, decisions: [], approvals: [] }),
  checkpointWhen: () => false,
});

/** The last measured run of the Ticket's done-when check: the output already cut to what a reader gets, and how long it took. */
export type StoredDoneCheck = {
  command: string;
  exitCode: number;
  timedOut: boolean;
  output: string;
  durationMs: number;
};

/** This period's done-when check: how many ready Reports it refused, whether it passed, and the last measurement. */
export type DoneCheckState = {
  refusals: number;
  // The check passed in this period: a replay after a crash between the measuring commit and the Report's commit does not
  // measure a second time.
  passed: boolean;
  last: StoredDoneCheck;
};

export type TicketStateValue = {
  latestReport: StoredReport | null;
  reportHistory?: ReportHistory;
  // How this period ended: its own ending Report (`ready`, `dropped` or `failed`). `seq` is its place in the Ticket's
  // report count, stored with the text and times so a reader never pairs one record's sequence with another's text.
  result: { state: EndingState; text: string; evidence: string | null; at: number; seq?: number } | null;
  // null: no question was ever asked in this period. Records written before S5 hold null and lack `idle`.
  attention: AttentionState | null;
  // Set by an `idle` Report, cleared by any other Report and by any delivery. Absent before S5, read as false.
  idle: boolean;
  // What this period took from each Source that hands Triggers to a Ticket (`SourceContext.deliver`, C2): the count is
  // the flood limit's evidence, kept in the period it counts so a resumed period starts from zero. Absent before C2.
  sourceDeliveries?: Record<string, number>;
  // Follow-ups handed to this period's Executor, append-only (the delivery ledger). Absent before S4.
  // `context`/`pointsAt` are Main's additions, kept beside the rendered `text` so a reader can tell them apart.
  // `whenBusy` is how a person's message reaches a run that is still going (`input.mode`), kept here so Recovery drives
  // a crash's missed delivery the way the person sent it; absent on a job's end, which carries no person's choice.
  deliveries: DeliveryLedgerEntry[];
  // reportSeq at the first submission of each submissionKey: "did this run report?" is reportSeq > submissions[key].
  submissions: Record<string, number>;
  // Set by the intent commit of a stop (S6) and never cleared: nothing new reaches the Executor or Main for this period.
  // Absent before S6, read as false.
  stopping?: boolean;
  // How many progress reports this period relayed. The old storage name keeps the allowance across an upgrade; the cap
  // keeps a chatty session from turning the Ticket's thread into a log. Absent until the first batch.
  notes?: number;
  // P7's progress signal: when an accepted progress Report last arrived, monotonic, so a repeat changes nothing. Distinct
  // from the newest Report's time, because a stall is a silent Executor, not a Ticket that stopped answering. Absent
  // until the first accepted progress.
  lastProgressAt?: number;
  // P7's count limit: whether this period holds one of its Executor's sessions, written by the limit check in the same
  // commit that counts the other Tickets (executor-sessions.ts). A reserved slot counts before dispatch and across a
  // crash; a successful start changes it to true. False after a refusal or a failed start without an earlier session.
  // An unchecked period (undefined) counts so concurrent starts cannot both take the last slot.
  holdsSession?: boolean | "reserved";
  // The done-when gate's memory for this period (`done-check.ts`, create_ticket's `doneWhen`). Absent until a ready Report
  // is measured, and on every Ticket that carries no check command.
  doneCheck?: DoneCheckState;
};

export const TicketStateDoc = defineDoc<TicketStateValue>({
  kind: "pivot.ticket-state",
  version: 1,
  scope: "task",
  initial: () => ({ latestReport: null, result: null, attention: null, idle: false, deliveries: [], submissions: {}, stopping: false }),
  checkpointWhen: () => false,
});

// One Ticket's Inbox mark, as stored. Public `InboxMark` is its readonly form; a document value is written in place.
export type InboxMarkState = {
  // The newest Report the person opened. Absent on a Ticket never opened.
  seen: InboxReportRef | null;
  // The Report the person handled, with the summary kept so the 처리됨 view can name it after the Ticket moves on.
  handled: (InboxReportRef & { state: ReportState; text: string; at: number; how: InboxHow }) | null;
  // Ids of open questions the person set aside for later.
  aside: string[];
};

/**
 * What the Inbox remembers, across browsers: one mark per Ticket. Session scope, so the phone and the desktop read the
 * same list and a restart keeps it. `migratedAt` is set by the one deploy-time sweep that marks the Reports already
 * waiting handled (`migrate-inbox.ts`); absent or null means the sweep has not run.
 */
export type InboxMarksState = {
  questions?: Record<string, { seenAt?: number; aside?: boolean }>;
  marks: Record<string, InboxMarkState>;
  migratedAt: number | null;
  replies?: { requestId: string; ticketId: string; report: InboxReportRef }[];
};

export const InboxMarksDoc = defineDoc<InboxMarksState>({
  kind: "pivot.inbox-marks",
  version: 1,
  scope: "session",
  initial: () => ({ marks: {}, migratedAt: null }),
  checkpointWhen,
});

// One Ticket's life, in one record of its own (re0 step 4, option B). A Ticket's work still runs in one Durable task per
// generation, so a task's terminal state stays the answer to "is this generation over?" (`isEnded`); this record is what a
// follow-up, a retry and a reader consult without scanning every task the store ever held for the Ticket.
//
// It holds the facts that outlive a generation. `generations` is the Assignment counter (S6): a faulted generation has no
// result to count, so the count cannot be re-derived from records, and a monotonic counter is what keeps numbers from
// repeating. `lane` is the Executor conversation, which a generation reuses instead of reaching the earlier tasks for it.
type TicketRecordValue = {
  // "" on a document nobody wrote: a family read of an unknown id creates the seed, so this is how absence reads.
  ticketId: string;
  // The newest generation's task; 0 before the first one is created.
  latestTaskId: number;
  // Stable per-instance person-facing identity, independent of task generations.
  number?: number;
  // Assignments the Ticket has ever started, across generations.
  generations: number;
  // The Executor conversation a new generation reuses; null when it must create one (a first generation, or a retry that
  // switched Executor, whose old conversation was set up for the other profile).
  lane: number | null;
  // The directory the newest period's Executor works in (its worktree when the Ticket has one): recorded at the start
  // phase and kept after the period ends, so the page can read files a Report names. Absent before a start and on
  // records written before it was recorded.
  workingDir?: string;
  // The Report relay counter's last value for this Ticket, carried across generations: a Report is relayed under
  // `report:<ticketId>:<seq>`, so a resumed generation's first Report must not dedupe onto an earlier one's relay.
  reportSeq: number;
  // Last accepted non-question progress Report; shared across periods and both Executor tools.
  lastProgressReportAt?: number;
  // Main's own notes this Ticket took (#692), by the note's key, with what the delivery did: a repeat of the same note
  // (a replayed tool call) never reaches the Ticket twice, across periods as well. Absent until the first Main note.
  notes?: Record<string, "delivered" | "resumed">;
};

export const TICKET_RECORD_KIND = "pivot.ticket-record";

// The ids of every Ticket with a record. A document family cannot be scanned (see OutboxDoc above), so every reader that
// asks "which Tickets exist" — a search, the Health board, the session count — reads this list instead of walking tasks.
// A Ticket is added in the commit that writes its record and removed in the commit that deletes it, so the list and the
// records cannot drift.
export const TICKET_INDEX_KIND = "pivot.ticket-index";

type TicketIndexState = { ticketIds: string[]; nextNumber?: number };

export const TicketIndexDoc = defineDoc<TicketIndexState>({
  kind: TICKET_INDEX_KIND,
  version: 1,
  scope: "session",
  initial: () => ({ ticketIds: [] }),
  checkpointWhen,
});

export const TicketRecordDoc = defineDocFamily<TicketRecordValue, null>({
  kind: TICKET_RECORD_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ ticketId: "", latestTaskId: 0, generations: 0, lane: null, reportSeq: 0 }),
  checkpointWhen,
});

/** Who the job's result goes to: Main, or the Executor of the Ticket whose shell started it. A job never changes owner. */
export type JobOwner = { readonly kind: "main" } | { readonly kind: "ticket"; readonly ticketId: string };

/** What Main's run was answering when the command started: its end names the thread the person asked in. */
export type JobOrigin =
  | { readonly kind: "trigger"; readonly triggerRef: string; readonly threadKey: string; readonly text: string }
  | { readonly kind: "report"; readonly ticketId: string }
  | { readonly kind: "none" };

/** The process group and its two files. `startedAt` is `ps -o lstart=` text, which rules out a reused pid. */
export type JobProcess = { readonly pid: number; readonly startedAt: string; readonly out: string; readonly exit: string };

export type JobState =
  | { readonly kind: "running" }
  | { readonly kind: "finished"; readonly exitCode: number }
  | { readonly kind: "killed"; readonly reason: string }
  /** The group is gone and wrote no exit code: a reboot, an OOM kill, or a pid the record can no longer prove. */
  | { readonly kind: "lost" };

export type JobRecordValue = {
  // "" on a document nobody wrote: a family read of an unknown id creates the seed, so this is how absence reads.
  id: string;
  command: string;
  process: JobProcess;
  owner: JobOwner;
  origin: JobOrigin;
  startedAtMs: number;
  state: JobState;
  // When the record left `running`; absent while it runs and on a record written before this field existed.
  endedAtMs?: number;
  // Where the end of the job was announced, so a rerun of the deliver phase never announces it twice.
  deliveredTo?: JobDelivery;
};

/** Who was told the job ended. `nobody`: the owner was gone, or the end was the Ticket's own (nothing to announce). */
export type JobDelivery = { kind: "main" } | { kind: "ticket"; ticketId: string } | { kind: "nobody" };

// One background shell job (`.scratch/main-never-blocks/issues/02`). Session scope, because a job outlives the run and
// the conversation that started it.
export const JobDoc = defineDocFamily<JobRecordValue, null>({
  kind: "pivot.job",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({
    id: "",
    command: "",
    process: { pid: 0, startedAt: "", out: "", exit: "" },
    owner: { kind: "main" },
    origin: { kind: "none" },
    startedAtMs: 0,
    state: { kind: "running" },
  }),
  checkpointWhen,
});

// `dropped`: ended jobs that fell out of `recent` and whose output files are still on disk; the job task deletes them.
// Optional because an index written before it existed has none.
type JobIndexState = { seq: number; running: string[]; recent: string[]; dropped?: string[] };

// The job id counter and the ids of the running jobs. A document family cannot be scanned (see OutboxDoc above), so
// every reader that asks "which jobs run now" reads this list.
export const JobIndexDoc = defineDoc<JobIndexState>({
  kind: "pivot.jobs",
  version: 1,
  scope: "session",
  initial: () => ({ seq: 0, running: [], recent: [] }),
  checkpointWhen,
});

/** One compaction a person asked for (`Core.compact`), keyed by its requestId. `requestId` is "" on an unwritten seed. */
export type CompactionRequestRecord = {
  requestId: string;
  conversationId: number;
  // The reference the person used: "main", or the Ticket whose Executor conversation it is.
  ref: "main" | { ticketId: string };
  instructions: string | null;
  startedAt: number;
  tokensBefore: number;
  // Durable's compaction task; null between the commit that records the request and the one that admits it.
  taskId: number | null;
  // The newest compaction task of the conversation before this request: Recovery adopts the first manual one after it.
  taskFloor: number;
  state: "running" | "compacted" | "nothing" | "failed" | "aborted";
  endedAt: number | null;
  tokensAfter: number | null;
  error: string | null;
};

export const CompactionRequestDoc = defineDocFamily<CompactionRequestRecord, null>({
  kind: "pivot.compaction-request",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ requestId: "", conversationId: 0, ref: "main", instructions: null, startedAt: 0, tokensBefore: 0, taskId: null, taskFloor: 0, state: "running", endedAt: null, tokensAfter: null, error: null }),
  checkpointWhen,
});

// A family cannot be scanned: the requests still running (Recovery follows them again), and each conversation's newest.
// `latest` is keyed by the conversation id as text.
type CompactionIndexState = { pending: { requestId: string; conversationId: number }[]; latest: Record<string, string> };

export const CompactionIndexDoc = defineDoc<CompactionIndexState>({
  kind: "pivot.compaction-requests",
  version: 1,
  scope: "session",
  initial: () => ({ pending: [], latest: {} }),
  checkpointWhen,
});
