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
import type { BlockEvent, HealthEntry, Report, ReportPicture, ReportState, ReportSurface, SourceInstance, ThreadKey, Trigger } from "@pivot/extension-api";
import type { AbortCompactionResult, CompactInput, CompactionStatus, CompactResult, ConversationRef } from "./api-conversation.ts";

export type * from "./api-conversation.ts";

/** The deterministic id of a Ticket: `key(source instance, start Trigger id, index)`. 16 hex characters; the key of every record, task, Receipt, Thread subscription and work directory. Text a person reads shows `<slug>-<ticketId>` (`displayId`); the tools accept either form. */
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
  | { readonly kind: "ticket"; readonly ticketId: TicketId };

/** How `receive` hands a Trigger on (S1a), plus the person's direct route to one Ticket. */
export interface ReceiveOptions {
  /**
   * Hands the Trigger to this Ticket instead of relaying it to the Main Session. An ended Ticket resumes, exactly like
   * `deliver`; a Stopped one refuses with `ticket_stopped`. The Trigger is recorded as any other, so a repeat is a
   * `duplicate`, and Main gets one passive entry naming the Ticket instead of a turn.
   */
  readonly deliverTo?: TicketId;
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
  /** Short name for the messenger's Ticket thread. Default: the first line of `brief`, clipped. Written in the person's own language. */
  readonly title?: string;
  /**
   * The title in English, as short keywords: the readable half of the Ticket's id (`<slug>-<ticketId>`). Only a model can
   * translate, so Main passes this when the title is not English; it is sanitized by the slug rules (lowercase ASCII
   * kebab-case, two words, 40 characters) and ignored when nothing is left of it. Default: the title's own words, and the
   * bare id when the title has none (a Korean title with no `slug`).
   */
  readonly slug?: string;
  /** The Executor the Ticket runs on: a configured entry id or the built-in one. Default: the default Executor. An unknown id is `invalid_input`. Stored on the Ticket, so every later period reaches the same Executor. */
  readonly executor?: string;
  /**
   * The git repository the work is in. The Ticket gets its own worktree of it on `branch` (default
   * `pivot/<slug>-<ticketId>`) from `base` (default: the remote's default branch, fetched first), and the Executor starts
   * there. A path that is not in a repository, or a Pivot without workspaces, is `invalid_input`.
   */
  readonly workspace?: { readonly path: string; readonly branch?: string; readonly base?: string };
  /**
   * The approved plan this Ticket is opened from, when `planApproval` is on. The plan must exist, be `approved`, and
   * share a word with `brief`; its card is copied to the Ticket as revision 1 with `approvedBy: owner`. With approval
   * off the plan is optional and a ticket may open without one.
   */
  readonly planId?: string;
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

/** @slice S4 */
export interface DeliverInput {
  readonly ticketId: TicketId;
  /** The Trigger being delivered; the core must have received it. */
  readonly source: SourceInstance;
  readonly triggerId: string;
  /**
   * Also subscribe the Trigger's Thread to the Ticket (an Attached Thread), in the same commit. Allowed only when the
   * message points at the Ticket and the messenger says the Thread is a conversation; default false.
   */
  readonly attachThread?: boolean;
  /**
   * Ids of this Ticket's open questions the message answers (S5). The core closes them in the commit that records the
   * delivery. Never inferred: a delivery without `answers` closes nothing. An id that is not open is `invalid_input`.
   */
  readonly answers?: readonly string[];
  /**
   * Main's own reading of the message: what it points back at and what the person wants, in a few sentences. Rendered to
   * the Executor as Main's interpretation, after the person's words and never instead of them, and stored on the delivery
   * record. Optional: a delivery without it is handed over exactly as before.
   */
  readonly context?: string;
  /**
   * An earlier Trigger the message points back at. The core quotes its text from that Trigger's own record (at most
   * POINTS_AT_TEXT_MAX characters) and stores the link. It must have been received; otherwise `invalid_input`.
   */
  readonly pointsAt?: { readonly source: SourceInstance; readonly triggerId: string };
}

/** @slice S4 */
export interface DeliverResult {
  /**
   * `delivered`: the Ticket was open. `resumed`: it had ended and is open again as the same Ticket. `held`: it had ended,
   * the message shares nothing with the approved card's goal, and no Assignment opened until a revision is approved.
   */
  readonly result: "delivered" | "resumed" | "held";
  readonly ticketId: TicketId;
  /** `true`: the Trigger's Thread now follows the Ticket. A repeated call returns the recorded value. */
  readonly attached: boolean;
  /** The question ids this delivery closed; present only when `answers` was given (S5). */
  readonly answered?: readonly string[];
}

/** @slice S1a */
export interface ReplyInput {
  readonly threadKey: ThreadKey;
  readonly text: string;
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

/** @slice S1a */
export type ReportResult =
  /**
   * Recorded as the Ticket's latest Report. A `ready` Report also ends the open period as Completed (S1a), a `dropped`
   * Report ends it as Dropped (S4) and a `failed` Report ends it as failed: the Ticket stays retryable (S6), with
   * `stage: "open"` and status `failed`. The other states are recorded and relayed to the Main Session without a stage change;
   * from S5 `blocked`, `idle` and `question` change `TicketView.status` (never `stage`).
   */
  | { readonly result: "accepted"; readonly stage: TicketStage }
  /**
   * A ready Report whose Assignment started with a plan card, judged before the period's result was recorded: a required
   * criterion is unmet. The period stays open and the Ticket's stage does not change; `unmet` names every failed criterion
   * with its reason, and `retry` says whether the Executor may report again (`returned`, within the Assignment's
   * `planRetryLimit`) or the Ticket went to the Inbox (`escalated`, `question` naming the blocking question).
   */
  | {
      readonly result: "rejected";
      readonly stage: Extract<TicketStage, "open">;
      readonly unmet: readonly { readonly id: string; readonly text: string; readonly detail: string }[];
      readonly retry: "returned" | "escalated";
      readonly question?: string;
    }
  /**
   * A ready Report whose Assignment started with a plan card, held because a required owner criterion has no person's
   * judgement yet: the period stays open, no result is recorded, and the Ticket waits in attention. `awaiting` names each
   * such criterion with the evidence a person judges it by; a person's confirm or reject on the console's card decides
   * them (`planCriterionDecision`), and only then is the period's result recorded (or the attempt returned).
   */
  | {
      readonly result: "held";
      readonly stage: Extract<TicketStage, "open">;
      readonly awaiting: readonly { readonly id: string; readonly text: string; readonly evidence: string }[];
    }
  /**
   * The period already has a result, ended, or the Report is a repeat. A Report that arrives after a stop was decided is
   * also ignored, with `stage: "stopped"` (S6).
   */
  | { readonly result: "ignored"; readonly stage: TicketStage };

/**
 * One call from an Executor Session while it works (S10), either a heartbeat or — with `note` — a news report (S11).
 * @slice S10
 */
export interface ProgressInput {
  readonly ticketId: TicketId;
  /** What the session is doing now, in a few words. */
  readonly step: string;
  /** The last command it ran, or a notable fact. */
  readonly detail?: string;
  /** What a long step is waiting on. When nothing can happen until a person acts, report `blocked` instead. */
  readonly blocker?: string;
  /**
   * Something the person should hear before the work ends, in one or two sentences: the brief's premise turned out wrong,
   * a partial result is already usable, the work will take far longer than they expect, or a risky step is next. At most
   * `NOTE_MAX` characters; a longer one is refused, never trimmed.
   */
  readonly note?: string;
}

/** @slice S10 */
export type ProgressResult =
  /** The heartbeat or news report was recorded as the Ticket's latest Report and relayed to the Main Session. */
  | { readonly result: "relayed"; readonly at: number }
  /**
   * Nothing was written and nothing was relayed. `unchanged`: the same step was the last heartbeat; `rate`: one went out
   * less than the relay window ago. `waitMs` is when the next heartbeat may be relayed. Only a heartbeat is skipped.
   */
  | { readonly result: "skipped"; readonly reason: "unchanged" | "rate"; readonly waitMs: number }
  /** The news repeats the note this period relayed last: nothing was written and nothing was relayed. */
  | { readonly result: "repeat" }
  /** This period already relayed its notes' cap; the rest are refused so a chatty session cannot become a log. */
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
  /** Run the retry on another Executor than the Ticket's. Absent: the Ticket's own. An unknown id is `invalid_input`. A switch starts a new period with a fresh Executor conversation. */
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
  readonly id: string;
  readonly text: string;
  readonly blocking: boolean;
  /** Milliseconds since the Unix epoch. */
  readonly askedAt: number;
}

/**
 * What an open Ticket's Executor is doing right now, read from Durable's own run and task records (`pi.live`, the lane's
 * tool and generation tasks, `pi.agent`). A long Ticket reports rarely, so the age of its newest Report cannot tell a
 * working Ticket from one with nothing running; these fields can. Ages are handed over as start times (milliseconds since
 * the Unix epoch): the reader subtracts its own clock, so nothing here goes stale in storage.
 */
export interface TicketActivity {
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

/**
 * A Ticket's plan card: what it aims at, what it must produce, and the criteria the core measures completion by. The card
 * lives on the Ticket's record; its state moves `none → draft → proposed → approved` (or `rejected`), and every write is
 * a new `rev`. Absent on a Ticket written before plans existed, which reads as `none`.
 */
export type PlanState = "none" | "draft" | "proposed" | "approved" | "rejected";

/** Whether a proposed card waits for a person (`on`) or is approved by the core once its rules pass (`off`). */
export type PlanApproval = "on" | "off";

export type PlanCriterionKind = "command" | "artifact" | "owner";

/** `pending` until the core (or Main, for an owner criterion) judges it; a waived criterion never blocks completion. */
export type PlanCriterionStatus = "pending" | "met" | "unmet" | "waived";

/**
 * How one criterion is judged, matching its `kind`: `command` runs `cmd` and compares the exit code with `expect`
 * (default 0), optionally requiring `pattern` in the output; `artifact` names `path` or `pr` (at least one, refused at
 * entry otherwise): it checks the path exists (and its `sha256`, when given) and, when `pr` is given, that the pull
 * request is open; `owner` says what `evidence` must be attached for Main's judgement.
 */
export type PlanCheck =
  | { readonly cmd: string[]; readonly expect?: number; readonly pattern?: string }
  // `path` or `pr`: P1 stores and validates the criterion; running the command and asking gh about the PR are the settle
  // check's (P2), so a pr-only criterion is a complete card now and a judged one later.
  | { readonly path?: string; readonly sha256?: string; readonly pr?: number }
  | { readonly evidence: string };

export type PlanCriterion = {
  /** Short id the ticket's reports and the console name (`C1`, `C2`, …); unique within the card. */
  readonly id: string;
  /** The acceptance criterion in one sentence a person can check. */
  readonly statement: string;
  readonly kind: PlanCriterionKind;
  readonly check: PlanCheck;
  /** A required criterion must be `met` for the Ticket to complete; an optional one is recorded and never blocks. */
  readonly required: boolean;
  readonly status: PlanCriterionStatus;
};

/** One file or directory the plan must produce, as a path inside the Ticket's working directory. */
export type PlanDeliverable = { readonly path: string; readonly kind: "file" | "dir"; readonly mustExist: boolean };

/** A command the core may run besides the criteria (a verification pass); `expect` is its exit code. */
export type PlanVerification = { readonly cmd: string[]; readonly expect: number };

/** One criterion's verdict from an Assignment's ready-Report judgement; the detail says why a pending one could not run. */
export type PlanCriterionResult = { readonly status: PlanCriterionStatus; readonly detail?: string };

/**
 * How far an Assignment's judgement got: `requested` (durable, waiting for its runner), `running` (claimed; a process
 * that dies here does not re-run the commands, the attempt is `interrupted`), `done`, or `interrupted`.
 */
export type PlanJudgementStatus = "requested" | "running" | "done" | "interrupted";

/**
 * One Assignment's judgement of the card revision it started with, kept apart from the card's own statuses: the request
 * records the fixed criteria and their working directory, and the result is the verdict history for that Assignment.
 */
export type PlanJudgement = {
  readonly assignment: number;
  readonly rev: number;
  readonly taskId: number;
  readonly at: number;
  readonly status: PlanJudgementStatus;
  readonly criteria: PlanCriterion[];
  readonly workingDir?: string;
  readonly results?: Record<string, PlanCriterionResult>;
  readonly detail?: string;
  // The Report attempt this request judges (`latestReport.seq`): the completion it decides names exactly this attempt,
  // so a newer Ready (a new sequence and a new request) can never be completed by an older verdict.
  readonly seq?: number;
  /** The required owner criteria a held ready Report waits on: the console's plan read and a reopen find the hold. */
  readonly ownerHold?: string[];
};

/** One transition of a plan card, kept in the Ticket's append-only plan ledger. `by` is who made it or `auto`. */
export type PlanLedgerEntry = {
  readonly rev: number;
  readonly at: number;
  readonly from: PlanState;
  readonly to: PlanState;
  readonly by: "main" | "executor" | "auto" | "owner";
  /** The Assignment the move belongs to: criterion status resets per Assignment, the card and its ledger do not. */
  readonly assignment?: number;
  /** A judgement entry's criterion statuses by id (P2a); absent on a card move. */
  readonly criteria?: Readonly<Record<string, PlanCriterionStatus>>;
};

/**
 * What a standalone plan was written for: the person's request, saved with the card so the approval can open the Ticket
 * from storage alone — Main may be a fresh context (compacted, or a restart) when the person approves.
 */
export type PlanOrigin = {
  readonly triggerRef: string;
  /** The request text the Ticket's brief starts from. */
  readonly brief: string;
  readonly threadKey: string;
  readonly workspace?: { readonly path: string; readonly branch?: string; readonly base?: string };
};

/** The card as stored on the Ticket record. */
export type PlanValue = {
  readonly rev: number;
  readonly state: PlanState;
  readonly approval: PlanApproval;
  /** What the card is about, in the person's language; the Ticket created from it inherits it. */
  readonly title: string;
  readonly goal: string;
  readonly inputs: string[];
  readonly deliverables: PlanDeliverable[];
  readonly stop: string;
  readonly criteria: PlanCriterion[];
  readonly nonGoals: string[];
  readonly assumptions: string[];
  readonly risks: string[];
  readonly verification: PlanVerification[];
  readonly approvedAt?: number;
  readonly approvedBy?: "auto" | "owner";
  /** Standalone plans: the request and context the write saved, so the approval never depends on Main's memory. */
  readonly origin?: PlanOrigin;
};

/** A plan waiting for a person, as the console's approval list reads it: standalone, or a Ticket's proposed change. */
export type PlanView = PlanValue & {
  /** `plan`: a standalone plan Main must have approved before a Ticket opens; `ticket`: a proposed change to a Ticket's card. */
  readonly source: "plan" | "ticket";
  /** The standalone plan's id, for the decision; present with `source: "plan"`. */
  readonly planId?: string;
  /** Present on a Ticket's proposal. */
  readonly ticketId?: string;
  /** When the card last changed or was proposed, milliseconds since the Unix epoch. */
  readonly updatedAt: number;
  /**
   * On a Ticket card held for its owner: the held Report's identity and the owner criteria a person must judge before it
   * can decide the period (`source: "ticket"`, the card already approved). The console draws 확인/거절 for exactly these
   * entries and sends their identity back with the decision.
   */
  readonly awaiting?: readonly { readonly id: string; readonly assignment: number; readonly rev: number; readonly seq: number }[];
};

/** The person's decision on a proposed plan. */
export interface PlanDecisionInput {
  readonly source: "plan" | "ticket";
  readonly id: string;
  /** The revision the person saw on screen: the decision applies to exactly this one and is refused once it moved. */
  readonly rev: number;
  readonly decision: "approve" | "reject";
}

export interface PlanDecisionResult {
  readonly planId: string;
  /** The revision the decision confirmed, so the surface acknowledges what was approved rather than what it showed. */
  readonly rev: number;
  readonly state: PlanState;
}

/**
 * A person's judgement of one owner criterion, bound to the held Report's identity — not to the card: the same card
 * revision can be judged once per Assignment, and a decision for an older attempt (or a card revision that moved) is
 * refused instead of rewriting a past verdict.
 */
export interface PlanCriterionDecisionInput {
  readonly ticketId: TicketId;
  /** The Assignment whose held ready Report waits: from the plan read's `awaiting` entry. */
  readonly assignment: number;
  /** The card revision that attempt froze. */
  readonly rev: number;
  /** The ready Report's sequence in the Ticket. */
  readonly seq: number;
  /** The criterion's id on that request; it must be an owner criterion still pending there. */
  readonly criterionId: string;
  /** `confirm` marks it met; `reject` marks it unmet with `reason` and returns the held Report to the Executor. */
  readonly decision: "confirm" | "reject";
  readonly reason?: string;
}

export interface PlanCriterionDecisionResult {
  readonly rev: number;
  readonly criterionId: string;
  readonly status: PlanCriterionStatus;
  /**
   * What the judgement did to the held Report: `completed` (the period's result is recorded), `returned` or `escalated`
   * (the reject went back to the Executor, with the Inbox question on the cap), `recorded` (other owner criteria still
   * wait, or no ready Report was held), or `none` (the card is not held).
   */
  readonly outcome: "completed" | "returned" | "escalated" | "recorded" | "none";
  readonly question?: string;
}

/** @slice S1a */
export interface TicketView {
  readonly ticketId: TicketId;
  /**
   * What a person reads: `<slug>-<ticketId>`, or `ticketId` alone when the title left no slug (a Korean title, say). The
   * slug is stored when the Ticket is created and never recomputed, so this names one Ticket for good. @slice S8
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
  /** `titleOf(brief)`: the first line of the brief, at most 80 characters. @slice S8 */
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
  /** The plan card and its approval state; absent on a Ticket written before plans existed (which reads as `none`). */
  readonly plan?: PlanValue;
  /** Main's revision waiting for a person; the effective card above stays what completion is measured against. */
  readonly planProposal?: PlanValue;
  /** Each Assignment's ready-Report judgement of the card revision it started with, keyed by the Assignment number. */
  readonly planJudgements?: Readonly<Record<string, PlanJudgement>>;
  /** The newest Report the Ticket took. `seq` is its place in the Ticket's report count (absent on a record from before it). */
  readonly latestReport?: Report & { readonly receivedAt: number; readonly seq?: number };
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
    /**
     * A completion's unverified mark (issue 222's `unchecked`): every plan criterion that was still pending when the
     * period completed, with why. Absent when every criterion was met, waived, or blocked the completion instead (an
     * unmet required one keeps the period open).
     */
    readonly unchecked?: readonly { readonly id: string; readonly text: string; readonly detail?: string }[];
    /**
     * The gate-off mark: every required criterion judged unmet when the Ticket completed anyway (`runtime.planGate: off`),
     * with its reason. Absent when the gate is `required` or when none failed.
     */
    readonly unverified?: readonly { readonly id: string; readonly text: string; readonly detail?: string }[];
  };
}

/** One Ticket in a `tickets` page: bounded text only (free text is clipped to 160 characters). @slice S8 */
export interface TicketSummary {
  readonly ticketId: TicketId;
  /** `<slug>-<ticketId>`, or `ticketId` alone when the title left no slug. */
  readonly displayId: string;
  /** `titleOf(brief)`, at most 80 characters. */
  readonly title: string;
  readonly status: TicketStatus;
  readonly stage: TicketStage;
  readonly startThread: ThreadKey;
  /** The Start Thread first, then Attached Threads. */
  readonly threads: readonly ThreadKey[];
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly assignments: number;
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
 * How the person handled a Report: by opening it (`read`, the Inbox's own rule for a progress Report, and the one way of
 * handling that tells nobody), with the 처리 action (`explicit`), by answering Main about it (`reply`), or by the one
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
  readonly marks: Readonly<Record<TicketId, InboxMark>>;
  readonly asOf: number;
}

/**
 * One write to the Inbox. `seen` opens a Report (a progress one is handled by that alone); `handle` is the explicit
 * 처리; `unhandle` returns a handled Report to the list, read; `unread` makes a read Report fresh again (and returns an
 * auto-handled one to the list); `aside` and `unaside` put an open question away and bring it back. Every action is
 * idempotent, and `report` names the Report the page showed: a page whose Report is no longer the newest one changes
 * nothing, so a stale write never marks a Report the person did not see.
 * @slice S12
 */
export type InboxAction =
  | { readonly kind: "seen"; readonly ticketId: TicketId; readonly report?: InboxReportRef }
  | { readonly kind: "handle"; readonly ticketId: TicketId; readonly how: "explicit" | "reply"; readonly report?: InboxReportRef }
  | { readonly kind: "unhandle"; readonly ticketId: TicketId }
  | { readonly kind: "unread"; readonly ticketId: TicketId }
  | { readonly kind: "aside"; readonly ticketId: TicketId; readonly questionId: string }
  | { readonly kind: "unaside"; readonly ticketId: TicketId; readonly questionId: string };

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
  | { readonly kind: "open-tickets" }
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
  /** Plans waiting for a person's approval, newest write first: the console's approval list. */
  | { readonly kind: "plans" };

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
                    : Q extends { readonly kind: "plans" }
                      ? readonly PlanView[]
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

/** What a rendered entry is: the Trigger or input that started a turn, text the model said, a tool call, its result, a Report relay, or a note of the core or the context. @slice S9 */
export type EntryKind = "trigger" | "assistant" | "thinking" | "tool_call" | "tool_result" | "report" | "system";

/**
 * One rendered line of a conversation. One stored entry can render to several (an assistant turn with text and tool calls).
 * `text` and `args` are **not** bounded by the core: a tool result can be twelve kilobytes, and the console's card is
 * what clips it (and offers the rest). `args` is only cut when the harness cut it, and then it ends with `...`.
 * @slice S9
 */
export interface ConversationEntry {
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
    readonly state: string;
    readonly text: string;
    readonly evidence?: string;
    readonly ticketId?: string;
    readonly picture?: ReportPicture;
    /** The Report's A2UI surface, or one the core lowered from an older Report's `picture`. Absent when the entry carried none. */
    readonly surface?: ReportSurface;
    /**
     * The entry carried a stored surface that no longer reads (tampered, or written by a broken version). The page drops
     * the structured parts whole and keeps the summary and evidence. An absent surface without this flag is a Report
     * from before surfaces, or one whose optional surface was too large to store, and draws as plain text.
     */
    readonly surfaceUnreadable?: boolean;
    /** The Interview surface this Report carried, when it asked questions. Its own catalog and question ids. */
    readonly interview?: ReportSurface;
    /**
     * The Report's place in the Ticket's report count, and when the core accepted it. Both name the same accepted Report
     * the Ticket summary names, so a reader can show that one card and not a newer or older one.
     */
    readonly seq?: number;
    readonly receivedAt?: number;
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
}

/** @slice S9 */
export interface EntriesQuery {
  readonly conversation: ConversationRef;
  /** The `next` of the previous page: only entries older than it are read. Absent: from the newest. */
  readonly before?: string;
  /** Stored entries to read, 1 to 200. Default 50. */
  readonly limit?: number;
}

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
   * An Executor Session reports status for its Ticket. A `ready` whose Assignment started with a plan card is judged
   * against the card's criteria before its result is recorded (see `ReportResult`'s `rejected`); other states are not
   * judged. `ready` writes the
   * result, wakes the Ticket's open period so it ends as Completed (the Executor conversation is sealed once its run
   * finishes), and relays the Report to the Main Session so a person gets the result. `dropped` does the same and
   * ends the period as Dropped.
   *
   * Idempotent: once a terminal result is recorded or the period has ended, further Reports return `ignored`.
   * A Report with `question`, `withdraw`, or state `blocked` or `idle` changes `TicketView.status` and `questions`
   * in the same commit as its relay (S5).
   * Rejects `invalid_input` (unknown state, a malformed or over-limit question, `question` with `ready`/`dropped`),
   * `unknown_ticket`, `unavailable`.
   *
   * @slice S1a
   */
  report(report: Report): Promise<ReportResult>;

  /**
   * An Executor Session tells the Main Session what it is doing now, and — when it has news — what the person should hear
   * before the work ends. `progress` rides the Report relay: each call is recorded as a `progress` Report, so the Main
   * Session posts it in the Ticket's thread by the rule it already has for a status line, and no result is recorded and no
   * stage changes. Without `note` it is a heartbeat: the step is relayed only when it differs from the last relayed
   * heartbeat and at least the relay window has passed; otherwise nothing is written and nothing reaches the Main Session.
   * With `note` it is a news report (S11): the words go out at once, with no window, because a note exists for the moment
   * the window would hold; the cap in `NOTE_CAP` and the refusal of the same text twice are what bound it. Both forms move
   * the Ticket's progress signal and neither records a result, so a run that ends right after one is still asked for its
   * Report.
   *
   * Rejects `invalid_input` (empty ticketId or step, a non-string detail, blocker or note, an empty note, a note longer than
   * `NOTE_MAX`), `unknown_ticket`, `unavailable`. A call for a Ticket that ended, or whose stop was decided, is `ignored`; a
   * note identical to the last one this period relayed is `repeat`.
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
   * names another Executor. A Ticket whose period is open, or that ended Completed or Dropped, returns `not_retryable`. A
   * repeat returns the same Assignment number and starts nothing. Rejects `invalid_input`, `unknown_ticket`,
   * `ticket_stopped`, or `unavailable`.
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
   * A person's decision on a pending plan: a standalone plan waiting at the create gate (`source: "plan"`) or a Ticket's
   * proposed card change (`source: "ticket"`). Approving applies the revision; rejecting drops it. Neither is a model's call.
   */
  planDecision(input: PlanDecisionInput): Promise<PlanDecisionResult>;

  /**
   * A person's judgement of one owner criterion on a Ticket's approved card (the console's 확인/거절), bound to the
   * revision and criterion id the person saw. A confirm lets a held ready Report complete; a reject with its reason
   * returns the held Report to the Executor under the same retry rules. Neither is a model's call.
   */
  planCriterionDecision(input: PlanCriterionDecisionInput): Promise<PlanCriterionDecisionResult>;

  /**
   * Reads a conversation's entries, newest first, one page at a time. No side effects, never creates records, safe to
   * repeat. A Ticket whose Executor conversation does not exist yet (or never will: an Executor that is not an agent)
   * has an empty page. Rejects `invalid_input`, `unknown_ticket`, `unavailable`.
   *
   * @slice S9
   */
  entries(query: EntriesQuery): Promise<EntriesPage>;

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
   * @slice S9
   */
  watchEntries(
    input: WatchEntriesInput,
    listener: (entries: readonly ConversationEntry[]) => void,
    partialListener?: (partial: PartialAnswer | undefined) => void,
    blockListener?: (events: readonly BlockEvent[]) => void,
  ): Promise<EntryWatch>;

  /**
   * Sets the model and thinking level of one conversation's next request. Only the fields given change, `null` clears a
   * field, and an unknown model is the host's to refuse (the core has no registry). Durable applies an agent only when it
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
   * One Inbox write, answered with every mark as it now stands. A `seen` Report that is not a result (`progress`, `idle`,
   * `blocked`) is handled by that alone and sends nothing: a reading is quiet, where an explicit 처리가 would tell Main
   * and wake an Executor for no decision. A `ready`, `failed` or `dropped` Report needs `handle`. Handling sends a short
   * note to Main and, for a Report whose Ticket's period is still open, a delivery to its Executor; a `bulk` sweep at
   * open sends none. `handle` and `seen` name the Report the page showed, so a page holding a Report newer than this
   * Ticket's changes nothing. Every action is idempotent; a repeat returns the same marks and sends nothing again.
   * Rejects `invalid_input`, `unknown_ticket`, `unavailable`.
   *
   * @slice S12
   */
  inbox(action: InboxAction): Promise<InboxMarks>;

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
}

/** The entry points S1a implements. The rest stay type-only until their slice. */
export type S1aEntryPoint = "receive" | "createTicket" | "reply" | "report" | "read";

export type S1aCore = Pick<Core, S1aEntryPoint>;

/** The entry points S4 implements: S1a's plus `deliver`. */
export type S4EntryPoint = S1aEntryPoint | "deliver";

export type S4Core = Pick<Core, S4EntryPoint>;

/** What the host's HTTP server uses: S4's entry points plus `stop`, `retry`, `entries`, `watchEntries`, `progress` and `setAgent`, the job, Main and compaction controls the page drives, and closing a failed Receipt. */
export type ConsoleEntryPoint = S4EntryPoint | "stop" | "retry" | "entries" | "watchEntries" | "progress" | "setAgent" | "abortMain" | "jobs" | "killJob" | "dismissReceipt" | "compact" | "abortCompaction" | "inbox" | "planDecision" | "planCriterionDecision";

export type ConsoleCore = Pick<Core, ConsoleEntryPoint>;
