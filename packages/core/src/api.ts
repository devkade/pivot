// The public interface of the Pivot core: its entry points, only glossary terms.
//
// Nothing here names a Durable task or signal id, request id, conversation id, or document layout. Those stay inside the
// core implementation, so a Durable API change edits the core only.
//
// This file is types only: no runtime code, no stubs. Each entry point carries `@slice`, the first slice that implements it.
// Slices before it leave the entry point type-only.
//
// Error model, for every entry point:
// - A domain outcome ("already seen", "already ended", "thread is gone") is a returned value, never a throw, so a caller
//   that retries cannot mistake it for a failure.
// - A call that cannot be answered rejects with a `CoreError`. `retryable` says whether the same call may be repeated
//   unchanged; every entry point is safe to repeat (see its idempotency note).
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ReportSurface } from "@pivot/a2ui";
import type { BlockEvent, HealthEntry, ImageRef, InterviewOption, QuestionContext, Report, ReportWork, StoredReportPicture, ReportState, SourceInstance, ThreadKey, Trigger } from "@pivot/extension-api";
import type { AbortCompactionResult, ClearInput, ClearResult, CompactInput, CompactionStatus, CompactResult, ConversationRef } from "./api-conversation.ts";
import type { InputChoice, InputMode } from "./input-mode.ts";

/** Whether a single pending submission could still be withdrawn. */
export type WithdrawResult = { readonly result: "withdrawn" | "placed" | "settled" | "unknown" };

/** A single message in the conversation the person sent it to. */
export interface WithdrawInput {
  /** Main, or the Ticket whose Executor holds the message. */
  readonly conversation: "main" | { readonly ticketId: string };
  /** The Source entry the message came in on: the console's own for a message a person typed. */
  readonly source: { readonly entry: string };
  /** The id the message was sent under (`clientMessageId`). */
  readonly triggerId: string;
}

export type * from "./api-conversation.ts";

/** The deterministic id of a Ticket: `key(source instance, start Trigger id, index)`. 16 hex characters; the key of every record, task, Receipt, Thread subscription and work directory. Text a person reads shows `T-<number>` (`displayId`); tools also accept the alias and legacy slug-id forms. */
export type TicketId = string;

export type CoreErrorCode =
  /** The input is malformed (empty text, a negative index, a Report with an unknown state). Not retryable. */
  | "invalid_input"
  /** `createTicket` named a Trigger the core never received. Deliver it through `receive` first. Not retryable. */
  | "unknown_trigger"
  /** The ticketId names no Ticket. Not retryable. */
  | "unknown_ticket"
  /** The threadKey was never seen in a Trigger or opened by the core, so a reply cannot be routed. Not retryable. */
  | "unknown_thread"
  /** The thread's source has no messenger, so `reply` has nothing to send through. Answer in plain text in the Main conversation. Not retryable. */
  | "no_messenger"
  /** The Ticket was Stopped by a person and never resumes (S6). Not retryable. */
  | "ticket_stopped"
  /** `createTicket` or `deliver` named a Trigger the user typed straight into another Ticket (`ReceiveOptions.deliverTo`); only `stop` may act on it. Not retryable. */
  | "trigger_owned"
  /**
   * `createTicket` named a Trigger whose own Source did not allow starting a Ticket from it (`Trigger.mayStart`: a
   * schedule that came due, set with a brief that does not start work). Not retryable.
   */
  | "no_start_permission"
  /** The Ticket waits on a person's answer, so an automatic follow-up was refused instead of piled up behind the question. Not retryable. */
  | "attention"
  /** A Source already handed this Ticket's period its limit of Triggers (`SourceContext.deliver`). Not retryable. */
  | "too_many"
  /** Storage failed or Pivot is closing or reopening (Recovery). Retryable with the same input. */
  | "unavailable";

/** What every entry point rejects with. The class lives in the core implementation; callers read `code` and `retryable`. */
export interface CoreError extends Error {
  readonly code: CoreErrorCode;
  readonly retryable: boolean;
}

export type Disposition =
  /**
   * Dropped before the Main Session. S1a rule: the Trigger was not addressed to Pivot and its Thread has no
   * Subscriptions. Eval and Gate (not used yet) will refine "unaddressed" later.
   */
  | { readonly kind: "filtered"; readonly reason: "unaddressed" }
  /**
   * Sent to the Main Session. `candidates` are the Tickets subscribed to the Trigger's Threads, then the Tickets the
   * message points at, at receive time (empty for a new Thread). `started` are the Tickets the Main Session
   * created from this Trigger, and the ticketId also lands here: it grows when `createTicket` runs for this
   * Trigger. `delivered` are the Tickets the Main Session handed this Trigger to with `deliver` (S4).
   */
  | {
      readonly kind: "main-session";
      readonly candidates: readonly TicketId[];
      readonly started: readonly TicketId[];
      readonly delivered: readonly TicketId[];
    }
  /** Handed straight to this Ticket because the user typed into its Executor (`ReceiveOptions.deliverTo`). */
  | { readonly kind: "ticket"; readonly ticketId: TicketId }
  /**
   * A person's `/clear` in one of the Trigger's Threads: the core started Main's context over instead of relaying it, so
   * nothing of it reached the model and no Ticket was chosen (`clearMain`).
   */
  | { readonly kind: "cleared" };

/** How `receive` hands a Trigger on (S1a), plus the person's direct route to one Ticket. */
export interface ReceiveOptions {
  /** The Main card explicitly selected by the person in the Console. */
  readonly mainQuestionId?: string;
  /** Only an explicit Console option click carries its key. */
  readonly mainOptionKey?: string;
  /** The surface the Console displayed when answering a Ticket. Older clients omit it. */
  readonly answerReportSeq?: number;
  /** The Report a Console reply handles once Main takes this input. */
  readonly reply?: { readonly ticketId: TicketId; readonly report: InboxReportRef };
  /**
   * Hands the Trigger to this Ticket instead of relaying it to the Main Session. An ended Ticket resumes, exactly like
   * `deliver`; a Stopped one refuses with `ticket_stopped`. The Trigger is recorded as any other, so a repeat is a
   * `duplicate`, and Main gets one passive entry naming the Ticket instead of a turn.
   */
  readonly deliverTo?: TicketId;
  /**
   * With `deliverTo`: the open questions this Trigger answers, closed in the same commit as its delivery. The console's
   * answer route uses this so a person's choice reaches the Executor without a Main turn. A repeat passes them again and
   * closes nothing twice; an id that is not open is `invalid_input`.
   */
  readonly answers?: readonly string[];
  /**
   * This one message's own pick of how it reaches a turn that is already going (`input.mode`): `queue` or `steer`, or
   * `other` for the mode the setting does not use, which is what the console's Option+Enter sends. Absent: the setting.
   * It rides with the delivery to a Ticket exactly as with the relay to Main, so both surfaces obey one choice.
   */
  readonly inputMode?: InputChoice;
}

/** @slice S1a */
export interface ReceiveResult {
  /** `duplicate`: this Source instance already delivered this triggerId; nothing was recorded or relayed again. */
  readonly result: "accepted" | "duplicate";
  /** The Disposition now on record: the new one, or the original one for a duplicate. */
  readonly disposition: Disposition;
  /**
   * Present when this call handed the Trigger to a Ticket (fan-out's choice, or `deliverTo`): `delivered` for a Ticket that
   * was open, `resumed` for one that had ended and came back. On a repeat it is the recorded delivery's result, so a
   * retrying caller gets the same answer without a second hand-over.
   */
  readonly delivery?: DeliverResult["result"];
  /**
   * The mode this message took, so the page can say what it is waiting for: present when this call relayed it to Main or
   * handed it to a Ticket, absent on a repeat (nothing new was admitted) and on a filtered or cleared Trigger.
   */
  readonly inputMode?: InputMode;
}

/** @slice S1a */
export interface CreateTicketInput {
  /** The start Trigger: the pair identifies it, and the core must have received it already. */
  readonly source: SourceInstance;
  readonly triggerId: string;
  /** Separates several Tickets created from one Trigger. Default 0. */
  readonly index?: number;
  /** What the Executor Session is asked to do. Non-empty. */
  readonly brief: string;
  /**
   * One shell command that must pass before a `ready` Report is recorded: the Ticket's own check, such as
   * `pnpm run check:static`. Set only when the person's own words name such a check (a command, or "tests pass" as the end
   * of the work); never invented. It is validated as a one-line command and stored on the Ticket (its periods copy it).
   *
   * The core runs it in the Ticket's directory before it records a ready Report. A passing run attaches the measured
   * result to that Report's evidence; a failing one refuses the Report and returns the end of its output to the session, at
   * most `MAX_DONE_CHECK_REFUSALS` times, after which the next ready Report is accepted with the failure attached. The gate
   * never keeps a Ticket open and never blocks a person, and a Ticket without `doneWhen` behaves exactly as before.
   */
  readonly doneWhen?: string;
  /** Concise work title in the person's language: 3–5 words (2 for compact noun phrases), at most 64 characters. Missing or invalid: a generic work-report title, never the brief. */
  readonly title?: string;
  /**
   * The title in English, as short keywords for a worktree branch, not the person-facing alias. Only a model can
   * translate, so Main passes this when the title is not English; it is sanitized by the slug rules (lowercase ASCII
   * kebab-case, two words, 40 characters) and ignored when nothing is left of it. Default: the title's own words, and the
   * no slug when the title has none (a Korean title with no `slug`).
   */
  readonly slug?: string;
  /** The Executor the Ticket runs on: a configured entry id or the built-in one. Default: the default Executor. An unknown id is `invalid_input`. Stored on the Ticket, so every later period reaches the same Executor. */
  readonly executor?: string;
  /** Only when the person requests a model for this work. Validated against Pi's registry and credentials before creation; retained on resume. An Executor without an agent profile is refused because it manages its own model. Omitted: the Executor's configured model, unchanged. */
  readonly model?: { readonly provider: string; readonly model: string };
  /** Only when the person requests a thinking level for this work, as one of Pi's levels. Retained on resume and retry. An Executor without an agent profile is refused because it manages its own session. Omitted: the Executor's configured level, unchanged. */
  readonly thinkingLevel?: ModelThinkingLevel;
  /**
   * The git repository the work is in. The Ticket gets its own worktree of it on `branch` (default
   * `pivot/<slug>-<ticketId>`) from `base` (default: the remote's default branch, fetched first), and the Executor starts
   * there. A path that is not in a repository, or a Pivot without workspaces, is `invalid_input`.
   */
  readonly workspace?: { readonly path: string; readonly branch?: string; readonly base?: string };
}

/** @slice S1a */
export interface CreateTicketResult {
  readonly ticketId: TicketId;
  /** `false`: the Ticket already existed; no second Ticket, thread, acknowledgement, or Assignment was made. */
  readonly created: boolean;
  /** The answer destination. It is not yet usable when `opening` is pending. */
  readonly startThread: ThreadKey;
  readonly opening?: "pending" | "failed";
}

/**
 * Main's own message to a Ticket's Executor, with no person's Trigger behind it (#692): context or a follow-up Main
 * already holds, such as a repaired worktree or a Report it extracted. The Executor reads it marked as Main's, never as
 * the person's words, and the Ticket's history keeps it as Main's.
 */
export interface MainNote {
  /** What Main tells the Executor. Non-empty. */
  readonly text: string;
  /**
   * Names this note for a repeat: the same key reaches the Ticket once, so a replayed tool call never hands the same
   * note over twice. The deliver tool passes its own call's id.
   */
  readonly key: string;
}

/** @slice S4 */
export interface DeliverInput {
  readonly ticketId: TicketId;
  /** The Trigger being delivered; the core must have received it. Give this, or `note`, never both. */
  readonly source?: SourceInstance;
  readonly triggerId?: string;
  /** Main's own message to this Ticket, when no person's message asks for it. Give this, or the Trigger fields, never both. */
  readonly note?: MainNote;
  /**
   * Also subscribe the Trigger's Thread to the Ticket (an Attached Thread), in the same commit. Allowed only when the
   * message points at the Ticket and the messenger says the Thread is a conversation; default false. Only with a Trigger.
   */
  readonly attachThread?: boolean;
  /**
   * Ids of this Ticket's open questions the message answers (S5). The core closes them in the commit that records the
   * delivery. Never inferred: a delivery without `answers` closes nothing. An id that is not open is `invalid_input`.
   * Only with a Trigger: an answer is the person's.
   */
  readonly answers?: readonly string[];
  /**
   * Main's own reading of the message: what it points back at and what the person wants, in a few sentences. Rendered to
   * the Executor as Main's interpretation, after the person's words and never instead of them, and stored on the delivery
   * record. Optional: a delivery without it is handed over exactly as before. Only with a Trigger: a `note` is Main's
   * own message already.
   */
  readonly context?: string;
  /**
   * An earlier Trigger the message points back at. The core quotes its text from that Trigger's own record (at most
   * POINTS_AT_TEXT_MAX characters) and stores the link. It must have been received; otherwise `invalid_input`.
   */
  readonly pointsAt?: { readonly source: SourceInstance; readonly triggerId: string };
  /** This delivery's own pick of how it reaches a running turn, as `ReceiveOptions.inputMode`; absent: the setting. */
  readonly inputMode?: InputChoice;
}

/** @slice S4 */
export interface DeliverResult {
  /** `delivered`: the Ticket was open. `resumed`: it had ended (Completed or Dropped) and is open again as the same Ticket. */
  readonly result: "delivered" | "resumed";
  readonly ticketId: TicketId;
  /** `true`: the Trigger's Thread now follows the Ticket. A repeated call returns the recorded value. */
  readonly attached: boolean;
  /** The question ids this delivery closed; present only when `answers` was given (S5). */
  readonly answered?: readonly string[];
}

/** @slice S1a */
export type ReplyInput = ({ readonly text: string; readonly questionRef?: never } | { readonly questionRef: string; readonly text?: never }) & {
  readonly threadKey: ThreadKey;
  /**
   * Names this reply. Repeating a reply with the same key never sends twice: the core derives the outgoing messageId
   * from it (the Main Session's `reply` tool passes its tool call id).
   */
  readonly idempotencyKey: string;
}

/** The core's record of one outgoing message. */
export interface Receipt {
  readonly messageId: string;
  readonly threadKey: ThreadKey;
  readonly text: string;
  /**
   * `pending`: recorded but the Channel has not confirmed it (a failed send; the outbox retries it).
   * `sent`: the Channel confirmed it. `gone`: the Thread no longer exists; sending stops.
   * `failed`: every attempt was used (OUTBOX_MAX_ATTEMPTS) and none landed; this answer reached no one and never will.
   */
  readonly status: "pending" | "sent" | "gone" | "failed";
  readonly attempts: number;
  /** Milliseconds since the Unix epoch. */
  readonly updatedAt: number;
  /** The Channel's own words about the last failed send; present once a send has failed, cleared when one lands. */
  readonly lastError?: string;
  /** When a person closed this `failed` Receipt (`dismissReceipt`): it left the health board and the status view. Milliseconds since the Unix epoch. */
  readonly dismissedAt?: number;
  /** Who closed it, as the caller of `dismissReceipt` named them. */
  readonly dismissedBy?: string;
  /** The Trigger this answers (`<entry>:<triggerId>`, the Thread's newest at `reply`); absent on an opening line. */
  readonly triggerRef?: string;
}

/** @slice S1a */
export interface ReplyResult {
  readonly receipt: Receipt;
}

/** What a refused ready Report measured: the command, its result, and where this refusal sits among the allowed rounds. */
export interface ReportRefusal {
  readonly command: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  /** The end of the command's combined output, as the session and the person read it. */
  readonly output: string;
  /** Which refusal this is, from 1. */
  readonly round: number;
  /** The refusal after which a ready Report is accepted with the failure attached. */
  readonly maxRounds: number;
}

/** @slice S1a */
export type ReportResult =
  /**
   * Recorded as the Ticket's latest Report. A `ready` Report also ends the open period as Completed (S1a), a `dropped`
   * Report ends it as Dropped (S4) and a `failed` Report ends it as failed: the Ticket stays retryable (S6), with
   * `stage: "open"` and status `failed`. The other states are recorded and relayed to the Main Session without a stage change;
   * from S5 `blocked`, `idle` and `question` change `TicketView.status` (never `stage`).
   */
  | {
      readonly result: "accepted";
      readonly stage: TicketStage;
      /** When the Ticket accepts a limited progress Report again, epoch ms. Absent when it accepts one now. */
      readonly nextProgressAt?: number;
    }
  /**
   * The period already has a result, ended, or the Report is a repeat. A Report that arrives after a stop was decided is
   * also ignored, with `stage: "stopped"` (S6). A repeat is marked `identical`: it repeated the latest accepted Report
   * in every field, so nothing was recorded or relayed.
   */
  | {
      readonly result: "ignored";
      readonly stage: TicketStage;
      readonly identical?: true;
      /** When the Ticket accepts a limited progress Report again, epoch ms. Absent when it accepts one now. */
      readonly nextProgressAt?: number;
    }
  /**
   * A `ready` Report the Ticket's `doneWhen` check refused (done-check.ts): nothing was recorded, and the session can fix
   * the cause and report ready again in the same run. `check.output` is the end of the command's output; `round` counts
   * this period's refusals. After `maxRounds` the next ready Report is accepted with the failure attached as evidence.
   */
  | { readonly result: "refused"; readonly stage: TicketStage; readonly check: ReportRefusal };

/** A meaningful report of findings, decisions, scope changes or milestones since the last one. @slice S10 */
export interface ProgressInput {
  readonly work?: ReportWork;
  readonly evidence?: string;
  readonly ticketId: TicketId;
  /** Findings, decisions, scope changes or milestones and their consequence. At most 600 characters, never trimmed. */
  readonly text: string;
}

/** @slice S10 */
export type ProgressResult =
  /** The progress report was recorded and relayed to the Main Session. `nextProgressAt` is when one is accepted again. */
  | { readonly result: "relayed"; readonly at: number; readonly nextProgressAt: number }
  /** The report repeats the latest one: nothing was written or relayed. */
  | { readonly result: "repeat"; readonly nextProgressAt?: number }
  /** This period already relayed its progress-report cap. */
  | { readonly result: "capped"; readonly cap: number }
  /** The Ticket ended, or a stop was decided: nothing reaches the Main Session. */
  | { readonly result: "ignored" };

/** @slice S6 */
export interface StopInput {
  readonly ticketId: TicketId;
}

/** @slice S6 */
export interface StopResult {
  /**
   * `stopped`: this call stopped the Ticket. `already_stopped`: repeating `stop` is a no-op. `already_ended`: the Ticket had
   * finished (Completed, Dropped, failed, a recorded result, or faulted) and nothing was stopped; a stop never turns a delivered
   * result into a Stopped Ticket.
   */
  readonly result: "stopped" | "already_stopped" | "already_ended";
  readonly ticketId: TicketId;
  /** Present exactly with `already_ended`: what the Ticket is. */
  readonly status?: TicketStatus;
}

/** @slice S6 */
export interface RetryInput {
  readonly ticketId: TicketId;
  /** Run the retry on another Executor than the Ticket's. Absent: the Ticket's own. An unknown id, or a switch to an Executor without an agent profile when the Ticket has a model override, is `invalid_input`. A supported switch starts a new period with a fresh Executor conversation and retains the Ticket's model. */
  readonly executor?: string;
}

/** @slice S6 */
export type RetryResult =
  /** A new Assignment started on the same Ticket (or the same one again, on a repeat). A Stopped Ticket refuses with `ticket_stopped`. */
  | { readonly result: "retried"; readonly ticketId: TicketId; readonly assignment: number }
  /** The Ticket is not in a state a retry applies to (working, waiting for a person, ended): nothing changed. */
  | { readonly result: "not_retryable"; readonly ticketId: TicketId; readonly status: TicketStatus };

/** The glossary outcomes plus `open` for a Ticket that has not ended. */
export type TicketStage = "open" | "completed" | "dropped" | "stopped";

/**
 * What a person would say the Ticket is doing now (S5). `working`, `attention`, `blocked` and `idle` are the open
 * statuses; `failed` is a period the Executor ended with a `failed` Report and `faulted` one whose restart limit was hit,
 * both retryable. `stage` stays the coarser lifecycle.
 */
export type TicketStatus = "working" | "attention" | "blocked" | "idle" | "completed" | "dropped" | "stopped" | "faulted" | "failed";

/** An open question of a Ticket (S5). */
export interface QuestionView {
  readonly context?: QuestionContext;
  readonly options?: readonly Omit<InterviewOption, "preview">[];
  readonly id: string;
  /** The Report carrying its answer surface, even when Main's current page has not loaded that entry. */
  readonly reportSeq?: number;
  readonly text: string;
  readonly blocking: boolean;
  /** Milliseconds since the Unix epoch. */
  readonly askedAt: number;
}

/** Where a waiting question comes from: Main itself, or a Ticket's Executor (#306). */
export type WaitingSource =
  | { readonly kind: "main" }
  | { readonly kind: "ticket"; readonly ticketId: string; readonly displayId: string; readonly title: string };

/**
 * One question waiting on the person (#306), whoever asked it: one of Main's own questions, or a Ticket's open question.
 * The list is Main's and the Tickets' together, oldest first (`waitingQuestions`).
 */
export interface WaitingQuestion extends Omit<QuestionView, "context"> {
  readonly seenAt?: number;
  readonly aside?: boolean;
  readonly source: WaitingSource;
  readonly kind?: "choice" | "text";
}

/** Where a decision or approval came from (#693): a Main question, a person's message, a Ticket Report, or Main itself. */
export type DecisionSource =
  | { readonly kind: "question"; readonly questionId: string }
  | { readonly kind: "message"; readonly triggerRef: string; readonly threadKey?: string }
  | { readonly kind: "ticket"; readonly ticketId: string; readonly reportSeq?: number }
  | { readonly kind: "main" };

/** What a decision or approval covers (#693): action kind, exact target (or `*`), and optional destination/qualifier. */
export interface DecisionScope {
  readonly kind: string;
  readonly target: string;
  readonly into?: string;
}

/** One pending request in Main's decision ledger (#693). It is a request, never an approval. */
export interface PendingDecisionView {
  readonly grant?: readonly string[];
  readonly id: string;
  readonly source: DecisionSource;
  readonly scope: DecisionScope;
  readonly resultingAction: string;
  readonly state: "pending" | "answered" | "approved" | "denied" | "withdrawn" | "revoked";
  readonly questionId?: string;
  readonly askedAt: number;
  readonly updatedAt: number;
  readonly answeredAt?: number;
  readonly answeredBy?: string;
  readonly closedAt?: number;
  readonly approvalId?: string;
  readonly reason?: string;
}

/** One explicit, scoped approval (#693). */
export interface ApprovalView {
  readonly id: string;
  readonly source: DecisionSource;
  readonly scope: DecisionScope;
  readonly resultingAction: string;
  readonly state: "active" | "used" | "revoked";
  readonly quote: string;
  readonly grantedAt: number;
  readonly updatedAt: number;
  readonly questionId?: string;
  readonly decisionId?: string;
  readonly standing?: true;
  readonly usedAt?: number;
  readonly usedFor?: string;
  readonly uses?: readonly { readonly at: number; readonly scope: DecisionScope; readonly resultingAction: string }[];
  readonly revokedAt?: number;
  readonly revokeReason?: string;
}

/** Main's durable decision ledger (#693): pending requests and explicit approvals, in full. */
export interface DecisionLedger {
  readonly decisions: readonly PendingDecisionView[];
  readonly approvals: readonly ApprovalView[];
}

/**
 * One decision or approval as a `decision` entry carries it (#693): the current snapshot Main's conversation shows the
 * Console. Entries are display-only and outlive a compaction or `/clear`, like question entries.
 */
export type DecisionRecord = {
  readonly record: "pending" | "approval";
  readonly id: string;
  readonly source: DecisionSource;
  readonly scope: DecisionScope;
  readonly resultingAction: string;
  readonly state: string;
  readonly questionId?: string;
  readonly decisionId?: string;
  readonly quote?: string;
  readonly standing?: true;
  readonly askedAt?: number;
  readonly grantedAt?: number;
  readonly updatedAt: number;
  readonly at: number;
};

/**
 * What an open Ticket's Executor is doing right now, read from Durable's own run and task records (`pi.live`, the lane's
 * tool and generation tasks, `pi.agent`). A long Ticket reports rarely, so the age of its newest Report cannot tell a
 * working Ticket from one with nothing running; these fields can. Ages are handed over as start times (milliseconds since
 * the Unix epoch): the reader subtracts its own clock, so nothing here goes stale in storage.
 */
export interface TicketActivity {
  /** A shell job owned by this Ticket is running, even if the model run has ended to wait for it. */
  readonly jobRunning?: true;
  /**
   * The newest moment the Executor's conversation recorded anything (milliseconds since the Unix epoch): its newest
   * entry, which a model call, a tool result and a hand-off placed for it all write. The Watchdog counts a stall from
   * here rather than from the last Report alone (ticket-activity.ts, detect.ts).
   */
  readonly lastActivityAt?: number;
  /** Present when the Executor runs outside a conversation the core can observe. */
  readonly unavailable?: true;
  /** Present while a run is in flight on the Ticket's Executor conversation. */
  readonly run?: {
    /** Tool rounds the run has taken (`pi.live.run.turns`). */
    readonly turns: number;
    /** The conversation's `maxTurns`; absent when it sets none. */
    readonly maxTurns?: number;
    /** The oldest tool call still running, with its most telling argument (a shell command, say), clipped. */
    readonly tool?: { readonly name: string; readonly since: number; readonly argument?: string };
    /** When the model call in flight started; present only while no tool runs (a generation waits on its tools). */
    readonly generationSince?: number;
  };
  /** Present when no run is in flight and one ran before: `answered`, or Durable's reason the run ended without an answer (`turn_limit`, `model_error`, `aborted`, ...). */
  readonly lastRun?: { readonly ended: string; readonly detail?: string };
}

/** @slice S1a */
export interface TicketView {
  readonly ticketId: TicketId;
  /**
   * What a person reads: `T-<number>`, allocated per instance and stable across restarts and generations. The
   * number is stored with the Ticket record, independently of its title, slug and task generation. @slice S8
   */
  readonly displayId: string;
  readonly stage: TicketStage;
  /** @slice S5 */
  readonly status: TicketStatus;
  /** The open questions, oldest first; `[]` when none or when the Ticket ended. @slice S5 */
  readonly questions: readonly QuestionView[];
  readonly start: { readonly source: SourceInstance; readonly triggerId: string; readonly index: number };
  readonly startThread: ThreadKey;
  /** When the Ticket opened with an answer channel. Absent when no opening announcement was tracked. */
  readonly openingAt?: number;
  /** Last observed platform post at opening: null for known empty, absent when unknown. */
  readonly openingAfter?: string | null;
  /** This Ticket's own fallback reached its channel, even without platform ordering evidence. */
  readonly openingFallbackSent?: boolean;
  /** Subscriptions: the Start Thread first, then Attached Threads in the order they were attached. */
  readonly threads: readonly ThreadKey[];
  readonly brief: string;
  /** The stored short work title, or a generic work-report name for a legacy Ticket. */
  readonly title: string;
  /** The start Trigger's `receivedAt` (milliseconds since the Unix epoch); 0 when the Trigger's record is absent. @slice S8 */
  readonly startedAt: number;
  /** The newest known activity of the Ticket (milliseconds since the Unix epoch). A Stopped or faulted Ticket has no stored end time. @slice S8 */
  readonly updatedAt: number;
  /** How many Assignments have started on this Ticket. */
  readonly assignments: number;
  /**
   * The directory the newest period's Executor works in: its own worktree of the Ticket's repository when it has one, else
   * the Ticket's work folder. Absent before a period starts and on records written before it was recorded. A file a
   * Report names is read relative to this directory, and never outside it.
   */
  readonly workingDir?: string;
  /**
   * The Ticket's own directory (`<workRoot>/<ticketId>`), the boundary for Report file pictures and Console file reads.
   * It is the Ticket's working folder for a non-git Ticket, and the parent of its worktree for a git Ticket. Absent only
   * when an older embedder does not provide it, when the recorded working folder stands as the boundary.
   */
  readonly ticketDir?: string;
  /** The Ticket's git worktree when it has a repository, inside `ticketDir`; legacy worktree-relative paths resolve here. */
  readonly worktreeDir?: string;
  /** The person's requested model for this Ticket; absent when it follows the configured Executor default. */
  readonly model?: { readonly provider: string; readonly model: string };
  /** The person's requested thinking level for this Ticket; absent when it follows the Executor's configured level. */
  readonly thinkingLevel?: ModelThinkingLevel;
  /** The newest Report the Ticket took. `seq` is its place in the Ticket's report count (absent on a record from before it). */
  readonly latestReport?: Omit<Report, "picture"> & { readonly picture?: StoredReportPicture; readonly receivedAt: number; readonly seq?: number; readonly heartbeat?: boolean };
  /** The newest delivery of the open period on which Main added context or a pointer: what it told the Executor. */
  readonly deliveryContext?: { readonly context?: string; readonly pointsAt?: string; readonly at: number };
  /** Requested activity for an open Ticket: recorded run details, or an indication the Executor cannot be observed. */
  readonly activity?: TicketActivity;
  /** Set once the Ticket's period ended with a result (Completed with Ready; Dropped with Dropped; failed with Failed). */
  readonly outcome?: {
    readonly state: Extract<ReportState, "ready" | "dropped" | "failed">;
    readonly text: string;
    readonly evidence?: string;
    readonly endedAt: number;
  };
}

/** One Ticket in a `tickets` page: bounded text only (free text is clipped to 160 characters). @slice S8 */
export interface TicketSummary {
  readonly ticketId: TicketId;
  /** Stable per-instance sequential alias, such as `T-11`. */
  readonly displayId: string;
  /** The stored short work title, at most 64 characters. */
  readonly title: string;
  readonly status: TicketStatus;
  readonly stage: TicketStage;
  readonly startThread: ThreadKey;
  /** The Start Thread first, then Attached Threads. */
  readonly threads: readonly ThreadKey[];
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly assignments: number;
  /** The person's model override, as in TicketView. */
  readonly model?: { readonly provider: string; readonly model: string };
  /** The person's thinking level override, as in TicketView. */
  readonly thinkingLevel?: ModelThinkingLevel;
  /** `<state>: <text>` of the newest Report (the outcome for an ended Ticket), clipped. */
  readonly latest?: string;
  /**
   * The newest Report (the outcome for an ended Ticket) as its own fields, without evidence or picture: what a list
   * of arrivals reads, text clipped, `receivedAt` and `seq` naming the one report a person has or has not seen.
   */
  readonly latestReport?: {
    readonly state: ReportState;
    readonly text: string;
    readonly receivedAt: number;
    readonly seq?: number;
    /** Legacy heartbeat mark, retained for stored history. Every progress-state Report is Main/history only. */
    readonly heartbeat?: boolean;
  };
  /** The open questions, text clipped. */
  readonly questions: readonly QuestionView[];
  /** As `TicketView.activity`. */
  readonly activity?: TicketActivity;
}

/** The filters of a `tickets` query; every given filter must hold. @slice S8 */
export interface TicketsWhere {
  readonly status?: readonly TicketStatus[];
  /** The Ticket is subscribed to this Thread (Start or Attached). */
  readonly threadKey?: ThreadKey;
  /** Every term (whitespace separated, at most 8) is a case-insensitive substring of the Ticket's text. */
  readonly text?: string;
}

/**
 * How the person handled a final Report: with the quiet 확인함 (`read`, which tells nobody), with the 처리 action
 * (`explicit`), by answering Main about it (`reply`), or by the one
 * deploy-time sweep that closed the backlog (`bulk`).
 */
export type InboxHow = "read" | "explicit" | "reply" | "bulk";

/**
 * One Report as an Inbox mark names it: its place in the Ticket's count when stored, and when the core accepted it.
 * A type alias, not an interface: the core stores it inside a durable document, and only object literals carry the
 * implicit index signature that a JsonObject needs.
 */
export type InboxReportRef = {
  readonly seq?: number;
  readonly receivedAt: number;
};

/** What the Inbox remembers about one Ticket; the console derives its sections from these and the Ticket list. */
export interface InboxMark {
  /** The newest Report the person opened. */
  readonly seen: InboxReportRef | null;
  /**
   * The Report the person handled, kept with its summary so the 처리됨 view can name it after the Ticket has moved on.
   * `at` is when it was handled; `how` how.
   */
  readonly handled: (InboxReportRef & { readonly state: ReportState; readonly text: string; readonly at: number; readonly how: InboxHow }) | null;
  /** Ids of open questions the person set aside for later. */
  readonly aside: readonly string[];
}

/** Every Inbox mark, keyed by Ticket id. `asOf` is the core's clock when they were read. */
export interface InboxMarks {
  readonly waiting: readonly WaitingQuestion[];
  readonly marks: Readonly<Record<TicketId, InboxMark>>;
  readonly asOf: number;
}

/**
/**
 * One write's answer: the whole Inbox, exactly as every write answered before, plus the one mark this write left (null
 * when it changed nothing). A page that only needs to know what its own write did takes `changed` and never reads the
 * whole map, so the answer to a 확인함 does not grow with the Inbox.
 */
export interface InboxWriteResult extends InboxMarks {
  readonly changed: { readonly ticketId: TicketId; readonly mark: InboxMark } | null;
}

/**
 * One write to the Inbox. `seen` opens a final Report without handling it; `handle` is the person's own
 * handling: `read` is the quiet 확인함, which tells nobody, `explicit` the 처리 that tells Main and the Executor, `reply`
 * a message to Main about it; `unhandle` returns a handled Report to the list, read; `unread` makes a read Report fresh
 * again (and returns an auto-handled one to the list); `aside` and `unaside` put an open question away and bring it back. Every action is
 * idempotent, and `report` names the Report the page showed: a page whose Report is no longer the newest one changes
 * nothing, so a stale write never marks a Report the person did not see.
 * @slice S12
 */
export type InboxAction =
  | { readonly kind: "seen"; readonly ticketId: TicketId; readonly report?: InboxReportRef }
  | { readonly kind: "handle"; readonly ticketId: TicketId; readonly how: "read" | "explicit" | "reply"; readonly report?: InboxReportRef }
  | { readonly kind: "unhandle"; readonly ticketId: TicketId }
  | { readonly kind: "unread"; readonly ticketId: TicketId }
  | { readonly kind: "question-seen" | "aside" | "unaside"; readonly ticketId: TicketId; readonly questionId: string };

/** One bounded page of Tickets, newest activity first. @slice S8 */
export interface TicketPage {
  /** At most `limit`. */
  readonly items: readonly TicketSummary[];
  /** Tickets matching every filter of `where`. */
  readonly total: number;
  /** Tickets per status among those matching `where.threadKey` and `where.text` (the `status` filter is not applied to the counts). */
  readonly counts: Readonly<Record<TicketStatus, number>>;
  /** The core's clock when the page was read. */
  readonly asOf: number;
  /** Cursor `<updatedAt>:<ticketId>` of the last item, present when more Tickets match. */
  readonly next?: string;
}

/** @slice S1a */
export interface ThreadView {
  readonly threadKey: ThreadKey;
  /** Tickets subscribed to this Thread, oldest Subscription first; kept after a Ticket ends. */
  readonly tickets: readonly TicketId[];
  /** When Pivot last posted in this Thread (ms since the epoch); 0 when it never did. @slice S1a */
  readonly lastMessageAt: number;
  readonly lastMessageOrder?: string;
}

/** One Health board entry; `key` is namespaced by the extension name (`<extension>/<entry key>`). */
export type HealthBoardEntry = HealthEntry;

export type ReadQuery =
  /** One Ticket. With `activity`, an open Ticket's view also says what its Executor is doing (`TicketView.activity`). @slice S1a */
  | { readonly kind: "ticket"; readonly ticketId: TicketId; readonly activity?: boolean }
  /** Every Ticket whose stage is `open`, oldest first. @slice S1a */
  | { readonly kind: "open-tickets"; readonly activity?: boolean }
  /** The Disposition of one Trigger. @slice S1a */
  | { readonly kind: "disposition"; readonly source: SourceInstance; readonly triggerId: string }
  /** What one Thread is subscribed to. @slice S1a */
  | { readonly kind: "thread"; readonly threadKey: ThreadKey }
  /** One outgoing message's Receipt. @slice S1a */
  | { readonly kind: "receipt"; readonly messageId: string }
  /** The Health board: every extension's current entries. @slice S1a */
  | { readonly kind: "health" }
  /** A bounded page of Tickets of any stage, filtered and ordered by newest activity. @slice S8 */
  | { readonly kind: "tickets"; readonly where?: TicketsWhere; readonly limit?: number; readonly cursor?: string; readonly activity?: boolean }
  /** What one conversation's next request would ask for; `undefined` for a Ticket whose Executor conversation does not exist yet (as `entries`). @slice S10 */
  | { readonly kind: "agent"; readonly conversation: ConversationRef }
  /** One conversation's size, its running compactions and the newest one a person requested; `undefined` as for `agent`. @slice S11 */
  | { readonly kind: "compaction"; readonly conversation: ConversationRef }
  /** Every Inbox mark: what the person has opened, handled and set aside, by Ticket. Reads only. @slice S12 */
  | { readonly kind: "inbox" }
  /** Every question waiting on the person (#306): Main's own and the Tickets' open ones, oldest first. Reads only. */
  | { readonly kind: "waiting" }
  /** Main's durable decision ledger (#693): pending requests and explicit approvals with source, scope and state. Reads only. */
  | { readonly kind: "decisions" };

/** The answer type of each query. A missing record is `undefined`; `read` never creates anything and never throws for absence. */
export type ReadResult<Q extends ReadQuery> = Q extends { readonly kind: "ticket" }
  ? TicketView | undefined
  : Q extends { readonly kind: "open-tickets" }
    ? readonly TicketView[]
    : Q extends { readonly kind: "disposition" }
      ? Disposition | undefined
      : Q extends { readonly kind: "thread" }
        ? ThreadView | undefined
        : Q extends { readonly kind: "receipt" }
          ? Receipt | undefined
          : Q extends { readonly kind: "health" }
            ? readonly HealthBoardEntry[]
            : Q extends { readonly kind: "tickets" }
              ? TicketPage
              : Q extends { readonly kind: "agent" }
                ? AgentSettings | undefined
                : Q extends { readonly kind: "compaction" }
                  ? CompactionStatus | undefined
                  : Q extends { readonly kind: "inbox" }
                    ? InboxMarks
                    : Q extends { readonly kind: "waiting" }
                      ? readonly WaitingQuestion[]
                      : Q extends { readonly kind: "decisions" }
                        ? DecisionLedger
                        : never;

/** One background shell job: a command a shell tool started that outlived its call. @slice S11 */
interface JobSummary {
  /** `j1`, `j2`, ... unique within one Pivot home. */
  readonly id: string;
  readonly command: string;
  /** Main, or the Ticket of the Executor whose shell started it. A job never changes owner. */
  readonly owner: { readonly kind: "main" } | { readonly kind: "ticket"; readonly ticketId: TicketId };
  /** `lost`: the process group is gone and wrote no exit code. */
  readonly state:
    | { readonly kind: "running" }
    | { readonly kind: "finished"; readonly exitCode: number }
    | { readonly kind: "killed"; readonly reason: string }
    | { readonly kind: "lost" };
  /** Milliseconds since the Unix epoch. */
  readonly startedAtMs: number;
  /** The file the command's output goes to; it outlives Pivot and is deleted with the record. */
  readonly out: string;
  readonly pid: number;
}

/** What a conversation's next request would ask for. @slice S10 */
export interface AgentSettings {
  /** Absent when the conversation has no model of its own: a sealed Executor conversation, or one cleared with `null`. */
  readonly model?: { readonly provider: string; readonly model: string };
  /** The level Durable resolved: `off` when the conversation stores none. */
  readonly thinkingLevel: ModelThinkingLevel;
}

/** A change to one conversation's agent. @slice S10 */
export interface AgentChangeInput {
  readonly conversation: ConversationRef;
  /** Absent changes nothing; `null` clears it, so the conversation follows the host's model for its next Assignment. */
  readonly model?: { readonly provider: string; readonly model: string } | null;
  /** Absent changes nothing; `null` clears it. */
  readonly thinkingLevel?: ModelThinkingLevel | null;
}

/** What a rendered entry is: the Trigger or input that started a turn, text the model said, a tool call, its result, a Report relay, a note of the core or the context, a provider notice, one of Main's own questions (#306), or one of its decisions (#693). @slice S9 */
export type EntryKind = "trigger" | "assistant" | "thinking" | "tool_call" | "tool_result" | "report" | "system" | "reset" | "question" | "decision" | "notice";

/**
 * One of Main's questions to the person (#306), as a `question` entry carries it: the record it opened (`asked`), or the
 * close of one (`closed`). The Console folds them into the open list it shows under "waiting on you".
 */
export type QuestionRecord = {
  readonly number?: number;
  readonly event: "asked" | "closed";
  readonly context?: QuestionContext;
  readonly id: string;
  readonly text?: string;
  readonly kind?: "choice" | "text";
  readonly options?: readonly Omit<InterviewOption, "preview">[];
  readonly input?: "short" | "long" | "number" | "date";
  readonly blocking?: boolean;
  /** `asked` only: when Main asked it. */
  readonly askedAt?: number;
  /** `closed` only: when and by what the record closed. */
  readonly at?: number;
  readonly by?: "answer" | "withdrawn";
};

/** A live run's current step. A watch emits `undefined` when idle, including its initial snapshot. */
export type ConversationActivity =
  | { readonly kind: "model"; readonly id: string }
  | { readonly kind: "tool"; readonly id: string; readonly name: string }
  | { readonly kind: "waiting"; readonly id: string; readonly name: string };

/**
 * One rendered line of a conversation. One stored entry can render to several (an assistant turn with text and tool calls).
 * `text` and `args` are **not** bounded by the core: a tool result can be twelve kilobytes, and the console's card is
 * what clips it (and offers the rest). `args` is only cut when the harness cut it, and then it ends with `...`.
 * @slice S9
 */
export interface ConversationEntry {
  readonly triggerRef?: string;
  /** `<entry id>`, or `<entry id>.<part>` for the parts of an assistant turn. Ids grow with the conversation. */
  readonly id: string;
  /** Milliseconds since the Unix epoch; 0 when the entry carries no time. */
  readonly at: number;
  readonly kind: EntryKind;
  readonly text: string;
  /** `tool_call` and `tool_result` only: the tool's name. */
  readonly tool?: string;
  /** `tool_call` only: the arguments as JSON, whole. */
  readonly args?: string;
  /** `tool_call` and `tool_result` only: the model's id for the call, so a reader pairs a call with its result. */
  readonly callId?: string;
  /** `tool_result` only, and only when the tool failed. */
  readonly isError?: boolean;
  /** `assistant` and `thinking` only: the model that produced the entry, as `"<provider>/<model>"`. A redacted thinking block still came from one. */
  readonly model?: string;
  /** `assistant` only: the thinking level the request asked for. */
  readonly thinkingLevel?: ModelThinkingLevel;
  /** `report` only: what the Executor reported, without the relay lines `text` carries for Main. */
  readonly report?: {
    readonly context?: QuestionContext;
    readonly state: string;
    readonly text: string;
    readonly evidence?: string;
    readonly ticketId?: string;
    readonly picture?: StoredReportPicture;
    /** The Report's A2UI surface, or one the core lowered from an older Report's `picture`. Absent when the entry carried none. */
    readonly surface?: ReportSurface;
    /**
     * The entry carried a stored surface that no longer reads (tampered, or written by a broken version). The page drops
     * the structured parts whole and keeps the summary and evidence. `surfaceId` is the stored id when it is still well
     * formed and `reason` is the inspection's refusal, so a trace names the Report it fell back from. The refused
     * payload itself never reaches the page. An absent surface without this field is a Report from before surfaces, or
     * one whose optional surface was too large to store, and draws as plain text.
     */
    readonly surfaceUnreadable?: { readonly surfaceId?: string; readonly reason: "invalid" | "limits" };
    /**
     * The kind a stored top-level `picture` claimed, bounded, when the core cannot validate it (tampered, or written by
     * a broken version). The page names it as unreadable instead of drawing nothing; absent when the picture read.
     */
    readonly pictureUnreadable?: string;
    /** The Interview surface this Report carried, when it asked questions. Its own catalog and question ids. */
    readonly interview?: ReportSurface;
    /**
     * The Report's place in the Ticket's report count, and when the core accepted it. Both name the same accepted Report
     * the Ticket summary names, so a reader can show that one card and not a newer or older one.
     */
    readonly seq?: number;
    readonly receivedAt?: number;
    /** Kept in history and relayed to Main, but excluded from Inbox arrivals. */
    readonly heartbeat?: boolean;
    /**
     * The news form of the same progress Report (the Executor telling the person something rather than its usual step
     * log). Absent on an entry written before it was served, which is ordinary progress: it is never inferred.
     */
    readonly note?: boolean;
  };
  /** `assistant` only: the tokens the turn reported and what they cost. */
  readonly usage?: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly totalTokens: number;
    /** `cost.total`: what the provider billed, or the catalogue's estimate of it. */
    readonly cost: number;
  };
  /** `question` only: one of Main's own questions to the person, as it was asked or as it closed (#306). */
  readonly question?: QuestionRecord;
  /** `decision` only: one pending decision or approval snapshot from Main's durable ledger (#693). */
  readonly decision?: DecisionRecord;
  /**
   * `trigger` only: the images the person sent with the message, by ref, in the order they were sent. The bytes are not
   * here (a transcript page would be megabytes); a reader fetches them by ref. Absent on a message without images and on
   * an entry written before images existed.
   */
  readonly images?: readonly ImageRef[];
}

/** @slice S9 */
export interface EntriesQuery {
  readonly conversation: ConversationRef;
  /** The `next` of the previous page: only entries older than it are read. Absent: from the newest. */
  readonly before?: string;
  /** Stored entries to read, 1 to 200. Default 50. */
  readonly limit?: number;
}

/** A Report's identity within a Ticket, independent of its position in Main. */
export interface ReportQuery {
  readonly ticketId: TicketId;
  readonly seq: number;
}

/** Only a queued Report can still be placed. An unplaced Report ended without an entry. */
export type ReportLookup =
  | { readonly result: "found"; readonly id: string; readonly at: number; readonly report: NonNullable<ConversationEntry["report"]> }
  | { readonly result: "queued" | "unplaced" | "missing" };

/** A page of rendered entries, newest first. @slice S9 */
export interface EntriesPage {
  readonly items: readonly ConversationEntry[];
  /** The cursor for `before`, present when older entries may remain. */
  readonly next?: string;
}

/** @slice S9 */
export interface WatchEntriesInput {
  readonly conversation: ConversationRef;
  /** An entry id the caller already has: entries after it are delivered first. Absent: only entries that arrive later. A gap larger than the replay window is not replayed; read it with `entries`. */
  readonly after?: string;
}

/** A running watch of new entries. @slice S9 */
export interface EntryWatch {
  /** Settles when the watch has ended: stopped, or the Pivot session closed. */
  readonly closed: Promise<void>;
  /** Idempotent. */
  stop(): Promise<void>;
}

/** What a part of the in-flight answer is: prose, the model's thinking, or a tool call. */
export type PartialKind = "text" | "thinking" | "tool_call";

/** One content part of the answer being written, by its index in the model message. */
export interface PartialBlock {
  readonly index: number;
  readonly kind: PartialKind;
  /** A text or thinking part's text; a tool call's name, never its arguments. */
  readonly text: string;
  /** False for the last part while the model is still writing it. */
  readonly closed: boolean;
}

/**
 * The answer a conversation is writing now, before it is an entry. `gen` names the generation attempt and `since` its
 * start; the console keys its provisional row on both. A value of `undefined` means no answer is being written.
 */
export interface PartialAnswer {
  readonly gen: string;
  readonly since: number;
  readonly blocks: readonly PartialBlock[];
}

export interface Core {
  /**
   * A Source extension hands over one Trigger. Dedupes by (source instance, triggerId), records the Trigger, updates its
   * Threads (every key in `threadKeys`, the first primary), records the Disposition, and, unless filtered, relays the
   * Trigger to the Main Session. Resolves once that is durably committed: the extension may then advance its read cursor.
   * It does not wait for the Main Session's turn, so a slow turn never holds up a Source.
   *
   * With `deliverTo` the Trigger goes to that Ticket's Executor Session instead: no filter decision and no relay, a
   * hand-over through `deliver` (so an ended Ticket resumes and a Stopped one refuses), and one passive entry in the Main
   * conversation naming the Ticket. Resolves once the hand-over is recorded, which is after the first commit.
   *
   * Idempotent: repeating a Trigger returns `duplicate` with the original Disposition and relays nothing (reconnect
   * catch-up replays history, so duplicates are the normal path). Rejects `invalid_input`, `unknown_ticket`,
   * `ticket_stopped` (both `deliverTo` only, and before anything is recorded), `unavailable`.
   *
   * @slice S1a
   */
  receive(trigger: Trigger, options?: ReceiveOptions): Promise<ReceiveResult>;

  /**
   * Starts a Ticket for a received Trigger. The Ticket's id is deterministic, so this is the idempotency key. In order:
   * returns the existing Ticket if there is one; asks the messenger to open a Ticket thread when it supports that;
   * then in ONE commit creates the Ticket, links the Start Thread (Subscription), records the ticketId in the Trigger's
   * Disposition, and queues the acknowledgement. The Executor Session is handed its Assignment after that commit.
   * The Main Session's `create_ticket` tool and host code call this same body.
   *
   * Idempotent: repeating it for the same (source, triggerId, index) returns `created: false` with the same ticketId and
   * does nothing else, however the calls interleave. Rejects `invalid_input`, `unknown_trigger`,
   * `trigger_owned` (a Ticket already holds this Trigger), `unavailable`.
   *
   * @slice S1a
   */
  createTicket(input: CreateTicketInput): Promise<CreateTicketResult>;

  /**
   * Hands a received Trigger to a Ticket's Executor Session. Delivering to an ended (Completed or Dropped) Ticket
   * resumes it as the same Ticket; a Stopped Ticket refuses with `ticket_stopped`. With `attachThread` the Trigger's
   * Thread is also subscribed, in the same commit. When the previous period has recorded its result but not settled
   * yet, the call waits for it (bounded); on timeout it rejects `unavailable`, and repeating it is safe. Idempotent per
   * (ticketId, source, triggerId), `attached` included: a repeat delivers nothing new. With `answers` the named open
   * questions close in the same commit (S5). Rejects `unknown_ticket`, `unknown_trigger`, `invalid_input`,
   * `ticket_stopped`, `trigger_owned` (a different Ticket holds this Trigger), `unavailable`.
   *
   * @slice S4
   */
  deliver(input: DeliverInput): Promise<DeliverResult>;

  /**
   * Sends text into a Thread through its Channel and records a Receipt. The Receipt is committed before the send, the
   * send carries the Receipt's messageId, and the Channel's answer updates it. A transient send failure leaves the Receipt
   * `pending`; `gone` is final. Resolves after the first send attempt, never waits for retries.
   *
   * Idempotent: the same `idempotencyKey` returns the same Receipt and never posts twice, even after Recovery.
   * Rejects `invalid_input`, `unknown_thread`, `no_messenger`, `unavailable`. A failed send is not an error: it is `status: "pending"`.
   *
   * @slice S1a
   */
  reply(input: ReplyInput): Promise<ReplyResult>;

  /**
   * An Executor Session reports status for its Ticket. The core does not judge it. `ready` writes the
   * result, wakes the Ticket's open period so it ends as Completed (the Executor conversation is sealed once its run
   * finishes), and relays the Report to the Main Session so a person gets the result. `dropped` does the same and
   * ends the period as Dropped.
   *
   * Idempotent: once a terminal result is recorded or the period has ended, further Reports return `ignored`.
   * A Report with `question`, `withdraw`, or state `blocked` or `idle` changes `TicketView.status` and `questions`
   * in the same commit as its relay (S5).
   *
   * A `ready` Report for a Ticket created with `doneWhen` runs that command first, in the Ticket's directory: a passing run
   * attaches its measured result to the Report's evidence, and a failing one returns `refused` with the end of the output,
   * recording nothing, until the last round (`MAX_DONE_CHECK_REFUSALS`) after which the ready Report is accepted with the
   * failure attached. The gate never blocks a person: a stop decided while the command runs wins, and the Report is
   * `ignored`.
   * Rejects `invalid_input` (unknown state, a malformed or over-limit question, `question` with `ready`/`dropped`),
   * `unknown_ticket`, `unavailable`.
   *
   * @slice S1a
   */
  report(report: Report): Promise<ReportResult>;

  /**
   * An Executor sends one meaningful progress report: findings, decisions, scope changes or milestones, never a step or
   * stage update. There is no heartbeat window or scheduled relay. Accepted reports are progress-state Reports in Main and
   * Ticket history, outside the Inbox, and do not count as the run's outcome. The existing three-minute minimum interval is
   * an anti-flood refusal, not a reminder to report; questions and non-progress states bypass it. The tool accepts at most
   * 600 characters and twelve reports per period. Repeated text is not relayed again. Stored heartbeat/note flags remain readable.
   * Rejects `invalid_input` (empty ticketId or text, non-string or overlong text), `unknown_ticket`, `unavailable`.
   * An ended or stopping Ticket is `ignored`.
   *
   * @slice S10
   */
  progress(input: ProgressInput): Promise<ProgressResult>;

  /**
   * A person stops a Ticket for good. One commit decides it: it flags the open period as stopping and seals the Executor
   * conversation, so no model request starts after it and no Report, delivery or retry is accepted. Then, in this order:
   * the Executor extension's `stop`, `Conversation.abort` on the Executor conversation (a resumed Ticket's conversation
   * belongs to its first, ended period), `abortTask` on the open period, and a bounded wait for the task to end. Stopped
   * never resumes. A crash in between is finished by Recovery from the flag.
   *
   * A Ticket that already finished (Completed, Dropped, failed, a recorded result, faulted) is not stopped: `already_ended` with its
   * `status`. Stopping a Stopped Ticket is `already_stopped`. Idempotent. Rejects `invalid_input`, `unknown_ticket`,
   * `unavailable` (also when the wait for the task times out; repeating the call finishes the stop).
   *
   * @slice S6
   */
  stop(input: StopInput): Promise<StopResult>;

  /**
   * Starts a new Assignment on a Ticket whose newest period ended `failed` (the Executor reported it could not do the work)
   * or faulted. It starts a new period on the same Executor conversation, like a Resume, or on a fresh one when `executor`
   * names another Executor. A Ticket whose period is open, or that ended Completed or Dropped, returns `not_retryable`; so
   * does a retry naming another Executor than the one an open retry already runs on. A repeat of the same call returns the
   * same Assignment number and starts nothing. Rejects `invalid_input`, `unknown_ticket`, `ticket_stopped`, or `unavailable`.
   *
   * @slice S6
   */
  retry(input: RetryInput): Promise<RetryResult>;

  /**
   * Reads recorded state. No side effects, never creates records, safe to repeat. Absence is `undefined` (or an empty
   * list), not an error. Rejects `unavailable`, and `invalid_input` for a malformed `tickets` query.
   *
   * @slice S1a for every query listed above
   */
  read<Q extends ReadQuery>(query: Q): Promise<ReadResult<Q>>;

  /**
   * Reads a conversation's entries, newest first, one page at a time. No side effects, never creates records, safe to
   * repeat. A Ticket whose Executor conversation does not exist yet (or never will: an Executor that is not an agent)
   * has an empty page. Rejects `invalid_input`, `unknown_ticket`, `unavailable`.
   *
   * @slice S9
   */
  entries(query: EntriesQuery): Promise<EntriesPage>;

  /** Reads one accepted Report without marking it seen. Requires a Ticket id and a positive safe integer sequence. */
  lookupReport(query: ReportQuery): Promise<ReportLookup>;

  /**
   * Calls `listener` with each batch of entries that arrive in the conversation, oldest first, in order, one call at a
   * time. When `partialListener` is given, it also receives the answer being written (and `undefined` once that answer
   * commits or the run ends), from the same watch value and without a second subscription. When `blockListener` is
   * given, it receives that answer as block events instead: each open, delta and close, then the generation's end with
   * the committed entries that replace it. A watch that opens while an answer is in flight first receives the blocks
   * still open, once; closed blocks are never replayed. Without those listeners the watch reads no partial answer and
   * behaves as before. Reads only. Rejects `invalid_input`, `unknown_ticket`, and `unavailable` (retryable) for a
   * Ticket whose Executor conversation does not exist yet.
   *
   * `activityListener` receives the initial run state and changes, independently of output, then `undefined` on idle.
   * @slice S9
   */
  watchEntries(
    input: WatchEntriesInput,
    listener: (entries: readonly ConversationEntry[]) => void,
    partialListener?: (partial: PartialAnswer | undefined) => void,
    blockListener?: (events: readonly BlockEvent[]) => void,
    activityListener?: (activity: ConversationActivity | undefined) => void,
  ): Promise<EntryWatch>;

  /**
   * Sets the model and thinking level of one conversation's next request. Only the fields given change, `null` clears a
   * field, and this conversation-setting path leaves an unknown model for the host to refuse. Durable applies an agent only when it
   * creates a conversation, so this writes the stored `pi.agent` explicitly; what a later open re-applies on top is the
   * host's setting (the Main Session's model and level every open, a Ticket's model at each period's start), and an
   * Executor's thinking level this call set survives both.
   *
   * Idempotent. Rejects `invalid_input`, `unknown_ticket`, `unavailable` (also for a Ticket whose Executor conversation
   * does not exist yet).
   *
   * @slice S10
   */
  setAgent(input: AgentChangeInput): Promise<AgentSettings>;

  /**
   * Stops the Main Session's current run and keeps its queue: every queued Trigger and Report stays and is answered by
   * the run this starts on them. Ticket tasks are background and keep running. Idempotent, and a no-op when Main is
   * idle. Rejects `unavailable`.
   *
   * @slice S11
   */
  abortMain(): Promise<void>;

  /** Every background shell job still running, then the recent ones, newest first. Reads only. @slice S11 */
  jobs(): Promise<readonly JobSummary[]>;

  /**
   * Kills one job's process group. A job that already ended is left as it is, so repeating the call is safe. Rejects
   * `invalid_input` for an unknown id, `unavailable`.
   *
   * @slice S11
   */
  killJob(input: { readonly jobId: string }): Promise<void>;

  /**
   * Closes one `failed` Receipt: a person has seen the answer that never arrived and wants it off the health board.
   * Records when and by whom, keeps the Receipt and its text, sends nothing, and drops it from the outbox's `failed`
   * list (the board and `readStatus` read that list). `by` is kept as `dismissedBy`. Repeating the call returns the
   * same Receipt. Rejects `invalid_input` for an unknown messageId or a Receipt that is not `failed`, `unavailable`.
   */
  dismissReceipt(input: { readonly messageId: string; readonly by: string }): Promise<Receipt>;

  /**
   * One Inbox write, answered with every mark as it now stands. Interim Reports are Main-only and cannot be marked;
   * their open questions still support `aside` and `unaside`. A `seen` final Report stays unhandled and sends nothing.
   * A `ready`, `failed` or `dropped` Report needs `handle`. Handling sends a short
   * note to Main and, for a Report whose Ticket's period is still open, a delivery to its Executor; a `bulk` sweep at
   * open sends none. `handle` and `seen` name the Report the page showed, so a page holding a Report newer than this
   * Ticket's changes nothing. Every action is idempotent; a repeat returns the same marks and sends nothing again.
   * Rejects `invalid_input`, `unknown_ticket`, `unavailable`.
   *
   * @slice S12
   */
  inbox(action: InboxAction): Promise<InboxWriteResult>;

  /**
   * Compacts one conversation now (Main by default), through Durable's own compaction task, so Main's summary is still the
   * ticket-state snapshot and an Executor conversation's is Durable's one summarizer call, with `instructions` as its
   * focus. Resolves once the compaction is admitted; `read({ kind: "compaction" })` follows it to its end. Refuses with
   * `busy` while any compaction runs in that conversation, and with `no_model` for a sealed Executor conversation. The
   * request is recorded before Durable admits it, so a crash in between is finished by Recovery.
   *
   * Idempotent per `requestId`: a repeat returns `repeat` and the recorded request. Rejects `invalid_input`,
   * `unknown_ticket`, `unavailable` (also for a Ticket whose Executor conversation does not exist yet).
   *
   * @slice S11
   */
  compact(input: CompactInput): Promise<CompactResult>;

  /**
   * Stops the compactions running in one conversation and resolves once each has settled. A compaction a model request
   * waits for is left alone and counted in `blocking`: stopping that run ends it. Nothing running is `aborted: 0`; a
   * stopped compaction leaves the context as it was. Idempotent. Rejects `invalid_input`, `unknown_ticket`, `unavailable`.
   *
   * @slice S11
   */
  abortCompaction(input: { readonly conversation?: ConversationRef }): Promise<AbortCompactionResult>;

  /**
   * Starts the Main Session's context over (`/clear`): Durable's `pi.reset` entry becomes the first entry of the active
   * context, so the next request carries the system prompt and the ticket-state header compaction writes (open Tickets,
   * the newest ended ones, no digest of what was said) and nothing else. Nothing durable is lost: Tickets, Reports,
   * Threads, the Inbox, open questions and the transcript are their own records, and the transcript keeps every row, the
   * reset among them. A message waiting in Main's queue is placed after the reset, in the new context.
   *
   * While Main is mid-run the reset is placed at that run's next boundary and the answer says `queued`: the request in
   * flight is not aborted, a boundary with tools ends that run, and what waited behind the reset answers in the new
   * context. An answer Main was still writing is therefore left unfinished (what it already committed stays in the
   * transcript). The header names the Tickets as they stood when the reset was admitted; its `asof=` line says when.
   * Idempotent per `requestId`: a repeat returns the same answer and clears nothing again. Rejects `invalid_input`,
   * `unavailable`. Only a person's Trigger reaches it: the HTTP route is a person's, and a Watchdog's notice or a Trigger
   * handed to a Ticket never clears.
   *
   * @slice S11
   */
  clearMain(input: ClearInput): Promise<ClearResult>;

  /**
   * Takes one person's message back before the conversation places it: Main when the relay was admitted and still waits, a
   * Ticket's Executor when its delivery waits. `withdrawn`: it will never reach a run, and a reconnect's retry cannot bring
   * it back; `placed`: a run already read it, so it cannot be taken back; `settled`: its run has finished; `unknown`: nothing
   * of this message is waiting here, and the page should keep its row until the conversation shows what happened.
   *
   * Rejects `unknown_ticket` (a Ticket id that is not open), `unavailable`. Only the console's own Triggers reach it.
   *
   * @slice S11
   */
  withdraw(input: WithdrawInput): Promise<WithdrawResult>;
}

/** The entry points S1a implements. The rest stay type-only until their slice. */
export type S1aEntryPoint = "receive" | "createTicket" | "reply" | "report" | "read";

export type S1aCore = Pick<Core, S1aEntryPoint>;

/** The entry points S4 implements: S1a's plus `deliver`. */
export type S4EntryPoint = S1aEntryPoint | "deliver";

export type S4Core = Pick<Core, S4EntryPoint>;

/** What the host's HTTP server uses: S4's entry points plus `stop`, `retry`, `entries`, `lookupReport`, `watchEntries`, `progress` and `setAgent`, the job, Main and compaction controls the page drives, and closing a failed Receipt. */
export type ConsoleEntryPoint = S4EntryPoint | "stop" | "retry" | "entries" | "lookupReport" | "watchEntries" | "progress" | "setAgent" | "abortMain" | "jobs" | "killJob" | "dismissReceipt" | "compact" | "abortCompaction" | "clearMain" | "inbox" | "withdraw";

export type ConsoleCore = Pick<Core, ConsoleEntryPoint>;
