import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { EntryId, ReportState } from "@pivot/extension-api";
import type { InboxHow, InboxReportRef, PlanJudgement, PlanLedgerEntry, PlanValue } from "./api.ts";

// The Reports that end a Ticket's period.
export type EndingState = "ready" | "dropped" | "failed";

const CHECKPOINT_AFTER_DELTAS = 8;
const checkpointWhen = (_value: unknown, _ops: unknown, info: { readonly deltasSinceBase: number }): boolean =>
  info.deltasSinceBase >= CHECKPOINT_AFTER_DELTAS;

export type DispositionState =
  | { kind: "filtered" }
  | { kind: "main-session"; candidates: string[]; started: string[]; delivered: string[] }
  // The user typed into this Ticket's Executor (`receive`'s `deliverTo`); Main never saw the Trigger as a message to route.
  | { kind: "ticket"; ticketId: string };

export type ReplyState = { messageId: string; author: { id: string; name: string | null } | null; text: string | null; fromPivot: boolean };

export type TriggerState = {
  received: boolean;
  source: { entry: EntryId };
  triggerId: string;
  threadKeys: string[];
  author: { id: string; name: string | null };
  text: string;
  receivedAt: number;
  addressed: boolean;
  raw: JsonObject;
  disposition: DispositionState | null;
  // Threads the text pointed at when it was received (the trigger's references), own Threads removed.
  references: string[];
  // The message the Trigger replied to (`Trigger.replyTo`). Absent on a plain message and on every record written before
  // the field existed, which read as a plain message: no migration is needed.
  replyTo?: ReplyState;
  // Tickets this Trigger was delivered to. Records written before S4 lack the field, so readers default it to [].
  // `answers` (S5): the question ids that delivery closed; present only when the delivery named some.
  // `context`/`pointsAt`: what Main told the Executor beside the person's words (its reading, and the triggerRef of the
  // earlier message it quoted); absent when Main added nothing and on every record written before the fields existed.
  // `at`: when the hand-over was committed; the Ticket's own delivery ledger goes with its period, this one is kept.
  // Absent on records written before the field existed.
  delivered: { ticketId: string; result: "delivered" | "resumed" | "held"; attached: boolean; at?: number; answers?: string[]; context?: string; pointsAt?: string }[];
  // The receive span's propagation carrier, for the answer's send-span link (#1). Absent without propagation, on old rows.
  trace?: Record<string, string>;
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
  // The Report's A2UI surface, stored after lowering. A reader that finds none lowers `text`/`evidence`/`picture` itself,
  // so a record written before surfaces existed still draws. Absent on those records.
  surface?: JsonObject;
  // The interview as the Executor sent it, kept for the same repeat check as `parts`.
  interview?: JsonObject;
  // The Interview surface the core lowered from `interview`. Separate from `surface`: its own id, catalog and questions.
  interviewSurface?: JsonObject;
  // True when the Report is a heartbeat from the progress tool (S10): the session is still working, so it must not count as
  // the run having answered (executor-context.ts). Absent on every other Report, and on records written before S10.
  heartbeat?: boolean;
  // True when the Report is a news report from the progress tool's `note` field (S11): `progress` like a heartbeat, but it
  // carries something the person should hear, so the relay line says so. It does not count as the run having answered
  // either. Exactly one of `heartbeat` and `note` is set on a Report the progress tool sends.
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
  options?: { key: string; label: string; result: string; recommended?: boolean }[];
  input?: "short" | "long" | "number" | "date";
  interviewId?: string;
};

type ClosedQuestion = { id: string; text: string; at: number; by: "answer" | "withdrawn" };

export type AttentionState = { open: QuestionState[]; closed: ClosedQuestion[] };

export type TicketStateValue = {
  latestReport: StoredReport | null;
  // How this period ended: its own ending Report (`ready`, `dropped` or `failed`). `seq` is its place in the Ticket's
  // report count, stored with the text and times so a reader never pairs one record's sequence with another's text.
  result: {
    state: EndingState;
    text: string;
    evidence: string | null;
    at: number;
    seq?: number;
    unchecked?: { id: string; text: string; detail?: string }[];
    // The gate-off mark: required criteria judged unmet when the completion was accepted anyway (`runtime.planGate: off`).
    unverified?: { id: string; text: string; detail?: string }[];
  } | null;
  // null: no question was ever asked in this period. Records written before S5 hold null and lack `idle`.
  attention: AttentionState | null;
  // Set by an `idle` Report, cleared by any other Report and by any delivery. Absent before S5, read as false.
  idle: boolean;
  // Follow-ups handed to this period's Executor, append-only (the delivery ledger). Absent before S4.
  // `context`/`pointsAt` are Main's additions, kept beside the rendered `text` so a reader can tell them apart.
  deliveries: { key: string; threadKey: string; text: string; at: number; answers?: string[]; context?: string; pointsAt?: string }[];
  // reportSeq at the first submission of each submissionKey: "did this run report?" is reportSeq > submissions[key].
  submissions: Record<string, number>;
  // Set by the intent commit of a stop (S6) and never cleared: nothing new reaches the Executor or Main for this period.
  // Absent before S6, read as false.
  stopping?: boolean;
  // When this period's newest Assignment started (S10), so a heartbeat can say how long it has run. Written by the start
  // phase. Absent on records written before the progress tool; readers fall back to the heartbeat's own time.
  assignmentStartedAt?: number;
  // The newest heartbeat the progress tool relayed: `content` is the step/detail/blocker the throttle compares (the
  // relayed text carries elapsed time, so it cannot be compared) and `at` is when it was relayed (S10). Task scope, so a
  // new period starts with no throttle memory. Absent until the first relayed heartbeat.
  latestProgress?: { content: string; at: number };
  // How many news reports this period relayed (S11). News is not throttled by the heartbeat's window, so the cap is what
  // keeps a chatty session from turning the ticket's thread into a log. Absent until the first news report.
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
  // The card this Assignment started with, fixed in the start commit: its ready Report is judged against this revision,
  // never a revision a person approved while the Assignment ran.
  planAtStart?: PlanValue;
  // Ready reports this Assignment returned for an unmet required criterion. `planRetryLimit` bounds it; past the bound
  // the report's unmet criteria go to the Inbox and this resets. Absent until the first returned report.
  criteriaReturns?: number;
  // The sequence of the newest Ready attempt a card judgement rejected. The same Report text may come again after that
  // attempt (the Executor fixed the work and reports the same summary): a rejected attempt is not an accepted Report
  // and must be judged again, never taken for a repeat.
  lastRejectedSeq?: number;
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
type InboxMarksState = { marks: Record<string, InboxMarkState>; migratedAt: number | null };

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
export type TicketRecordValue = {
  // "" on a document nobody wrote: a family read of an unknown id creates the seed, so this is how absence reads.
  ticketId: string;
  // The newest generation's task; 0 before the first one is created.
  latestTaskId: number;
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
  // The Ticket's approved plan card: revision 1 is the creation contract, and every later approved revision is here. Its
  // judgement reads this card, so a pending proposal can never change what completion is measured against.
  plan?: PlanValue;
  // A change Main wrote that a person has not decided (approval on, or a weakening change under either mode). The
  // approval list reads it; approving moves it into `plan`, rejecting drops it.
  planProposal?: PlanValue;
  // A change the Executor proposed to Main. It never becomes the card by itself: Main reviews it and writes a revision
  // through its own `plan` call. Kept apart from `planProposal`, which a person decides.
  executorPlanProposal?: PlanValue;
  // Each Assignment's ready-Report judgement, keyed by the Assignment number: its request (the fixed criteria and the
  // working directory) and the verdict, kept apart from the card so a later revision neither inherits nor loses it.
  planJudgements?: Record<string, PlanJudgement>;
  // The one held ready Report waiting for its owner: the identity of the judgement (assignment, card rev, report seq)
  // and the criteria a person has not judged yet. A decision names this identity, so a stale decision (an older
  // Assignment, a card revision that moved, a newer Report) is refused instead of rewriting past verdicts.
  planHold?: { assignment: number; rev: number; seq: number; criteria: string[]; at: number };
  // Follow-ups that arrived after the newest Assignment ended but shared no word with the approved card's goal: no
  // Assignment opened for them. Kept in arrival order, each with its trigger's identity; an approved revision whose
  // goal promises a message resumes the Ticket with that one, and the rest wait for later revisions.
  heldDeliveries?: {
    source: { entry: string };
    triggerId: string;
    threadKey: string;
    // The person's words, matched against the card's goal.
    triggerText: string;
    // The Executor's rendered delivery, used when the Ticket resumes.
    text: string;
    after: string;
    lane: number | null;
    at: number;
    context?: string;
    pointsAt?: string;
  }[];
};

export const TICKET_RECORD_KIND = "pivot.ticket-record";

// The ids of every Ticket with a record. A document family cannot be scanned (see OutboxDoc above), so every reader that
// asks "which Tickets exist" — a search, the Health board, the session count — reads this list instead of walking tasks.
// A Ticket is added in the commit that writes its record and removed in the commit that deletes it, so the list and the
// records cannot drift.
export const TICKET_INDEX_KIND = "pivot.ticket-index";

type TicketIndexState = { ticketIds: string[] };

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

// Every move of one Ticket's plan card, in order, appended and never rewritten: the record holds the newest card, this
// holds how it got there (who moved it, when, from which state). The console and the settle check read both.
type PlanLedgerValue = { ticketId: string; entries: PlanLedgerEntry[] };

export const PLAN_LEDGER_KIND = "pivot.plan-ledger";

export const PlanLedgerDoc = defineDocFamily<PlanLedgerValue, null>({
  kind: PLAN_LEDGER_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ ticketId: "", entries: [] }),
  checkpointWhen,
});

// A plan Main writes before any Ticket exists: the card, the id Main names in create_ticket, and every move it made.
// Session-scoped and family-keyed by planId, so approval and the create gate read one document, never a Ticket's record.
export type PlanRecordValue = PlanValue & { readonly planId: string; ledger: PlanLedgerEntry[] };

export const PLAN_KIND = "pivot.plan";
export const PlanDoc = defineDocFamily<PlanRecordValue, null>({
  kind: PLAN_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({
    planId: "",
    rev: 0,
    state: "none",
    approval: "on",
    title: "",
    goal: "",
    inputs: [],
    deliverables: [],
    stop: "",
    criteria: [],
    nonGoals: [],
    assumptions: [],
    risks: [],
    verification: [],
    ledger: [],
  }),
  checkpointWhen,
});

// The plans this session wrote, in order: a doc family cannot be listed, so the index is the list the console reads.
type PlanIndexValue = { planIds: string[] };

export const PLAN_INDEX_KIND = "pivot.plan-index";
export const PlanIndexDoc = defineDoc<PlanIndexValue>({
  kind: PLAN_INDEX_KIND,
  version: 1,
  scope: "session",
  initial: () => ({ planIds: [] }),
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
