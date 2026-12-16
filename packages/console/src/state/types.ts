// The shapes the page reads from the host's API, as far as the page uses them. The host owns the real types; the page
// is a browser bundle and imports none of them, so a field the page does not read is not listed.

import type { Attachment } from "./attachments.ts";

/** Optional on older Hosts and absent for inactive entries. */
export interface EntryWeb<Claim> {
  readonly digest: string;
  readonly slots: readonly Claim[];
}

/**
 * The views a person can open: Main, All, one Ticket, the job list as a body tab, one accepted Report as its own
 * document, or a new tab (v29p's 새 탭, a few ways in to the Inbox and Main). A Report is named by its Ticket and its
 * place in that Ticket's count, which the core never repeats.
 */
export type View =
  | { readonly kind: "main" }
  | { readonly kind: "all" }
  | { readonly kind: "jobs" }
  | { readonly kind: "new" }
  | { readonly kind: "ticket"; readonly id: string }
  | { readonly kind: "report"; readonly ticketId: string; readonly seq: number }
  | { readonly kind: "document"; readonly ticketId: string; readonly path: string };

/** Tab-local metadata, independent of the view's route and identity. */
export type Tab = View & { readonly pinned?: boolean };

/** What a person chose for the page's appearance: follow the system, or hold one of the two schemes. */
export type Theme = "system" | "light" | "dark";

/** The labels and units a chart's axes carry. */
interface ChartLabels {
  readonly title?: string;
  readonly xLabel?: string;
  readonly yLabel?: string;
  readonly xUnit?: string;
  readonly yUnit?: string;
}

/**
 * A stored Report picture, as data (the core's StoredReportPicture, including legacy tables): the page draws it and never parses HTML from it.
 * Unknown types and malformed values are refused by the core; the page draws only the kinds it knows.
 */
export type Picture =
  | { readonly type: "tree" | "diff" | "code"; readonly lines: readonly string[] }
  | { readonly type: "sequence"; readonly actors: readonly string[]; readonly messages: readonly { readonly from: string; readonly to: string; readonly label: string }[] }
  | { readonly type: "structure"; readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] }
  // The columns form a Report wrote before structure became a graph: stored Reports keep drawing it, and a new Report
  // that sends it is refused by the core.
  | { readonly type: "structure"; readonly columns: readonly (readonly string[])[] }
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | (ChartLabels & { readonly type: "chart"; readonly variant: "bar" | "line"; readonly categories: readonly string[]; readonly series: readonly { readonly name: string; readonly values: readonly number[] }[] })
  | (ChartLabels & { readonly type: "chart"; readonly variant: "scatter"; readonly series: readonly { readonly name: string; readonly points: readonly { readonly x: number; readonly y: number }[] }[] })
  | { readonly type: "pele" | "mermaid"; readonly source: string }
  | { readonly type: "file"; readonly path: string; readonly kind: "html" | "image" | "markdown" | "video" };

/** One node of a structure graph: the id its edges name, and the label a person reads. */
export interface GraphNode {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
}

/** One arrow of a structure graph: what it leaves, what it reaches, and what passes between them. */
export interface GraphEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
}

/** One Ticket's file as `GET /api/tickets/:id/file` returns it: text, or base64 image/video bytes. */
export interface TicketFile {
  readonly path: string;
  readonly kind: "html" | "markdown" | "image" | "video" | "text";
  readonly mime: string;
  readonly revision?: string;
  readonly text?: string;
  readonly data?: string;
}

/** A binding to the surface's data model, resolved by the page. */
export interface SurfacePath {
  readonly "@path": string;
}

export type SurfaceValue =
  | string
  | number
  | boolean
  | null
  | readonly SurfaceValue[]
  | { readonly [key: string]: SurfaceValue }
  | SurfacePath;

/** A stored surface the core refused: its id when still well formed, and why. The refused payload never reaches the page. */
export interface SurfaceUnreadable {
  readonly surfaceId?: string;
  readonly reason: "invalid" | "limits";
}

/** One entry of the flat A2UI component list the core stored with a Report. */
export interface SurfaceComponent {
  readonly id: string;
  readonly component: string;
  readonly [prop: string]: SurfaceValue | undefined;
}

export interface SurfaceMessage {
  readonly version: string;
  readonly createSurface?: { readonly surfaceId: string; readonly catalogId: string };
  readonly updateComponents?: { readonly surfaceId: string; readonly components: readonly SurfaceComponent[] };
  readonly updateDataModel?: { readonly surfaceId: string; readonly path?: string; readonly value?: SurfaceValue };
}

export type SurfaceMessages = readonly SurfaceMessage[];

export interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalTokens?: number;
  readonly cost: number;
}

/** One conversation entry as `/api/history` and `/api/follow` serve it. `tag` and `role` are the page's own (the All view). */
export interface Entry {
  readonly triggerRef?: string;
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly text?: string;
  readonly tool?: string;
  readonly args?: string;
  readonly callId?: string;
  readonly isError?: boolean;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly usage?: Usage;
  /** `report` only: the Report's own fields, without Main's relay lines (core ConversationEntry.report). */
  readonly report?: {
    readonly heartbeat?: boolean;
    /** The news form of a progress Report; absent on an entry written before the core served it. */
    readonly note?: boolean;
    readonly state: string;
    readonly text: string;
    readonly evidence?: string;
    readonly ticketId?: string;
    readonly picture?: Picture;
    readonly surface?: { readonly messages: SurfaceMessages };
    /** The core stored a surface that no longer reads; draw the whole-surface fallback, never a regenerated one. */
    readonly surfaceUnreadable?: SurfaceUnreadable;
    /** The kind a stored picture claimed when the core could not validate it; the page names it as unreadable. */
    readonly pictureUnreadable?: string;
    /** The Interview surface, when the Report asked questions; drawn in the Interview phase, not here. */
    readonly interview?: { readonly messages: SurfaceMessages };
    /** The accepted Report's place in the Ticket's count, and when the core accepted it (core ConversationEntry.report). */
    readonly seq?: number;
    readonly receivedAt?: number;
  };
  readonly tag?: string;
  readonly role?: string;
  /** `question` only: one of Main's own questions to the person, as it was asked or as it closed (#306). */
  readonly question?: EntryQuestion;
  /** `decision` only: one pending decision or approval snapshot from Main's ledger (#693). */
  readonly decision?: EntryDecision;
}

/** One of Main's questions, as `/api/history` and `/api/follow` serve it on its entry (#306). */
export interface EntryQuestion {
  readonly event: "asked" | "closed";
  readonly id: string;
  readonly text?: string;
  readonly kind?: "choice" | "text";
  readonly options?: readonly { readonly key: string; readonly number?: number; readonly label: string; readonly result: string; readonly recommended?: boolean; readonly pros?: string; readonly cons?: string }[];
  readonly input?: "short" | "long" | "number" | "date";
  readonly blocking?: boolean;
  readonly askedAt?: number;
  readonly at?: number;
  readonly by?: "answer" | "withdrawn";
}

/** One snapshot of Main's pending decision or explicit approval, as `/api/history` serves it (#693). */
export interface EntryDecision {
  readonly record: "pending" | "approval";
  readonly id: string;
  readonly source:
    | { readonly kind: "question"; readonly questionId: string }
    | { readonly kind: "message"; readonly triggerRef: string; readonly threadKey?: string }
    | { readonly kind: "ticket"; readonly ticketId: string; readonly reportSeq?: number }
    | { readonly kind: "main" };
  readonly scope: { readonly kind: string; readonly target: string; readonly into?: string };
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
}

/** A Main Report that can also be addressed by the single-Report lookup. */
export type ReportEntry = Entry & {
  readonly kind: "report";
  readonly report: NonNullable<Entry["report"]> & { readonly ticketId: string; readonly seq: number };
};

export interface Question {
  readonly id?: string;
  readonly reportSeq?: number;
  readonly text?: string;
  readonly blocking?: boolean;
  readonly askedAt: number;
}

/** How a Report was handled: by opening it, with 처리, by a reply to Main, or by the deploy-time sweep. */
export type InboxHow = "read" | "explicit" | "reply" | "bulk";

/** One Report as an Inbox mark names it. */
export interface InboxReportRef {
  readonly seq?: number;
  readonly receivedAt: number;
}

/** What the Inbox remembers about one Ticket, as `GET /api/inbox` serves it. */
export interface InboxMark {
  readonly seen: InboxReportRef | null;
  readonly handled: (InboxReportRef & { readonly state: string; readonly text: string; readonly at: number; readonly how: InboxHow }) | null;
  readonly aside: readonly string[];
}

/** Every Inbox mark, keyed by Ticket id; `asOf` is the host's clock when they were read. */
export interface InboxMarks {
  readonly marks: Readonly<Record<string, InboxMark>>;
  readonly asOf: number;
  /**
   * The host's clock of the newest answer about each Ticket. A write answers about one Ticket, so its answer is ordered
   * by that Ticket's own stamp instead of the whole map's (`asOf`); a whole read stamps every Ticket it lists.
   */
  readonly stamp?: Readonly<Record<string, number>>;
}

/** One Ticket as `/api/tickets` lists it. */
export interface Ticket {
  readonly ticketId: string;
  readonly displayId?: string;
  readonly title?: string;
  readonly model?: { readonly provider: string; readonly model: string };
  /** The person's thinking-level override for this Ticket, as `TicketView.thinkingLevel`; absent when it follows the Executor's own. */
  readonly thinkingLevel?: string;
  readonly status: string;
  readonly updatedAt: number;
  /** The newest Report (the outcome for an ended Ticket), as the list names it for the Inbox. */
  readonly latestReport?: { readonly state: string; readonly text: string; readonly receivedAt: number; readonly seq?: number; readonly heartbeat?: boolean };
  readonly questions?: readonly Question[];
}

/** A Ticket as `/api/tickets/<id>` reads it: the list's fields and the outcome, times and Assignments. */
export interface TicketDetail extends Ticket {
  readonly startedAt: number;
  readonly assignments: number;
  readonly outcome?: { readonly state?: string; readonly text?: string; readonly evidence?: string; readonly endedAt?: number };
}

/** The read of one Ticket on its own: the view, or the reason it failed. */
export type TicketRead = TicketDetail | { readonly error: string };

export interface Page<T> {
  readonly items: readonly T[];
  readonly next?: string;
  readonly counts?: Readonly<Record<string, number>>;
}

export interface ModelRef {
  readonly provider: string;
  readonly model: string;
}

export interface CatalogueItem extends ModelRef {
  readonly contextWindow: number;
  readonly thinkingLevels?: readonly string[];
  readonly cost: { readonly input: number; readonly output: number };
}

/** `GET /api/agents`: a conversation's model settings and the models Pi holds a credential for. */
export interface Agent {
  readonly settings?: { readonly model?: ModelRef; readonly thinkingLevel?: string };
  readonly catalogue: { readonly items: readonly CatalogueItem[] };
}

export interface HealthRow {
  readonly key: string;
  readonly status: string;
  readonly detail?: string;
  readonly updatedAt?: number;
}

export interface Access {
  readonly catalogs?: unknown;
  readonly reportLookup?: boolean;
  readonly state: string;
  readonly url?: string;
  readonly identity?: { readonly instance?: string; readonly home?: string; readonly defaultHome?: boolean };
  /** The absolute tree each Ticket's working folder sits under, as only an admitted person reads it; a prose path below it names a Ticket file. */
  readonly workRoot?: string;
}

/** One version a tree records: `package.json`'s, a release tag, and the commit it was built from. */
export interface UpdateVersionInfo {
  readonly pin?: string;
  readonly version?: string;
  readonly commit?: string;
  readonly tag?: string;
  /** Only the running version carries when its process started. */
  readonly startedAt?: number;
}

/** The update this process applied and waits to activate (update-apply.ts): what it did, and the restart it waits for. */
export interface UpdatePrepareInfo {
  /** `restarting`: nothing was prepared by this process, and only a restart of the code on disk was requested. */
  readonly phase: "idle" | "preparing" | "prepared" | "restarting" | "failed";
  readonly channel: "main" | "dev";
  readonly from?: string;
  readonly to?: string;
  readonly did: readonly string[];
  readonly at: number;
  readonly error?: string;
  readonly restart?: { readonly when: "now" | "after-work"; readonly requestedAt: number; readonly waiting?: string };
}

/**
 * `GET /api/update`: this tree's stand against its update channel, as the host counts it (update-check.ts there). The
 * three versions are what a person has to tell apart: the channel's newest, what is installed or checked out here, and
 * the code the running process loads.
 */
export interface UpdateInfo {
  readonly releaseBlocked?: string;
  readonly releaseResult?: { readonly tag?: string; readonly stage: "running" | "complete" | "failed"; readonly detail?: string };
  readonly devUpdate?: 2;
  readonly activeInstalled?: boolean;
  readonly request?: {
    readonly requestId: string;
    readonly target: string;
    readonly safe: string;
    readonly stage: "checking" | "installing" | "building" | "waiting" | "handover" | "verifying" | "complete" | "failed" | "canceled";
    readonly waiting?: string;
    readonly generation?: number;
    readonly failure?: { readonly stage: string; readonly recovery: string };
  };
  readonly kind: "checkout" | "release" | "none" | "off";
  readonly channel: "main" | "dev";
  readonly branch?: string;
  readonly behind: number;
  readonly ahead: number;
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
  readonly notes: readonly string[];
  readonly needs: readonly string[];
  readonly installOwed: boolean;
  readonly buildOwed: boolean;
  readonly versions: { readonly newest?: UpdateVersionInfo; readonly installed?: UpdateVersionInfo; readonly running?: UpdateVersionInfo };
  /** The code on disk is newer than the process that runs it: an update is not what this needs, a restart is. */
  readonly restartNeeded: boolean;
  /** Why an update cannot run here now: another branch, local changes, commits of its own, no channel. */
  readonly block?: "unknown" | "install" | "supervisor" | "protocol" | "schema" | "not-tracking" | "detached" | "other-branch" | "dirty" | "diverged" | "no-channel" | "git-failed";
  /** The held blocks, each with the changed paths that gave it. */
  readonly planHolds?: readonly { readonly block: string; readonly paths: readonly string[] }[];
  readonly fetchedAt?: number;
  readonly checkedAt: number;
  readonly problem?: "detached" | "no-upstream" | "no-channel" | "git-failed";
  readonly fetchError?: string;
  readonly detail?: string;
  readonly prepare?: UpdatePrepareInfo;
}

/** A caret kept while a composer is away: where it was, and whether it had focus. */
export interface Caret {
  readonly revision: number;
  readonly start: number;
  readonly end: number;
  readonly focused: boolean;
}

/** Where a conversation was scrolled to when its part went away. */
export type ScrollPosition = { readonly bottom: true } | { readonly anchor: string; readonly offset: number };

/** Which picker is open: a conversation's model or thinking-level list. */
export interface OpenPicker {
  readonly key: string;
  readonly which: "model" | "thinking";
}

/** What a part of the in-flight answer is: Markdown prose, thinking, a tool call or its result, or a Report (BlockKind). */
type StreamingKind = "text" | "thinking" | "tool_call" | "tool_result" | "report";

/** One block of the answer being written. `id` names it across its deltas; an older host's snapshot has none. */
interface StreamingBlock {
  readonly id?: string;
  readonly index: number;
  readonly kind: StreamingKind;
  readonly text: string;
  readonly closed: boolean;
}

/** The answer a conversation is writing now; `gen` and `since` key the provisional row. */
export interface StreamingAnswer {
  readonly gen: string;
  readonly since: number;
  readonly blocks: readonly StreamingBlock[];
}

/** One event of the core's block stream, as the follow stream carries it (the extension API's BlockEvent). */
export type StreamingEvent =
  | { readonly type: "block.open"; readonly conversation: string; readonly gen: string; readonly id: string; readonly index: number; readonly kind: StreamingKind; readonly at: number }
  | { readonly type: "block.delta"; readonly conversation: string; readonly gen: string; readonly id: string; readonly text: string }
  | { readonly type: "block.close"; readonly conversation: string; readonly gen: string; readonly id: string; readonly text?: string }
  | { readonly type: "generation.end"; readonly conversation: string; readonly gen: string; readonly entryIds: readonly string[] };

export type StreamingActivity =
  | { readonly kind: "model"; readonly id: string }
  | { readonly kind: "tool" | "waiting"; readonly id: string; readonly name: string };

export type Working =
  | { readonly kind: "sending" | "waiting" | "disconnected"; readonly since: number; readonly id?: undefined; readonly name?: undefined }
  | (StreamingActivity & { readonly since: number })
  | { readonly kind: "error"; readonly name: string; readonly since: number; readonly id?: undefined };

/** How a message reaches a run that is already going, as the settings file names it (`input.mode`). */
export type MessageMode = "queue" | "steer";

/** One message's own pick: a mode, or `other` for whichever one the setting does not use (the composer's Option+Enter). */
export type MessageChoice = MessageMode | "other";

/** A message this page sent that the conversation has not taken yet: the mode the host answered with, and its words. */
export interface PendingInput {
  readonly onTaken?: () => void;
  readonly images?: readonly Attachment[];
  /** The id the page posted it under; unique per message, so two identical texts stay two rows. */
  readonly id: string;
  readonly text: string;
  /** How the host said this message will reach a running turn; absent when the host did not say. */
  readonly mode?: MessageMode;
  readonly at: number;
}

export interface ConversationState {
  working?: Working;
  /**
   * Messages this page sent that have not reached the conversation yet, oldest first: a queued one waits for the running
   * turn to end and a steered one for the next tool boundary, and each stays here until its entry arrives. Not kept: a
   * reload forgets them, and the conversation then simply shows what actually arrived.
   */
  pending?: readonly PendingInput[];
  /** The last composer destination, so feedback stays visible even if its target chip changes. */
  sentTo?: View;
  readonly entries: Map<string, Entry>;
  oldest: string | undefined;
  exhausted: boolean;
  loaded: boolean;
  error: string | undefined;
  /** The answer being written now, when a follow has reported one. */
  partial?: StreamingAnswer;
}

/** One compaction a person asked for, as `GET /api/compaction` reports it (the core's `CompactionRequestView`). */
export interface CompactionRequest {
  readonly requestId: string;
  readonly state: "running" | "compacted" | "nothing" | "failed" | "aborted";
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly tokensBefore: number;
  readonly tokensAfter?: number;
  readonly error?: string;
}

/** `GET /api/compaction`: a conversation's size, its running compactions and the newest requested one. */
export interface CompactionStatus {
  readonly tokens: number;
  readonly running: readonly { readonly trigger: string; readonly blocking: boolean; readonly attempt: number }[];
  readonly last?: CompactionRequest;
  readonly failure?: { readonly trigger: string; readonly error: string };
}

/** Where a command's lines sit in its conversation: after the row that was newest when it ran, and what was typed. */
export interface EchoStart {
  readonly id: string;
  /** The key of that row; absent when the conversation had none, or once the row is gone, the lines sit at the end. */
  readonly after: string | undefined;
  readonly typed: string;
}

/**
 * A compaction a person asked for with /compact: `starting` until the core answered, `running` while the page follows
 * it, `busy` when another one already ran there, `stopping` while an abort settles, `done` once it ended; `said` is how
 * it ended and `tone` how that reads.
 */
export interface CompactEcho extends EchoStart {
  readonly kind: "compact";
  readonly phase: "starting" | "running" | "busy" | "stopping" | "done";
  readonly requestId?: string;
  /** The request as last read; its `startedAt` times the running line. */
  readonly last?: CompactionRequest;
  readonly said?: string;
  readonly tone?: "ok" | "quiet" | "error";
  /** Why the last read failed, while the request is still followed. */
  readonly error?: string;
  /** Why a Stop left it running: refused, or failed. */
  readonly notice?: string;
  /** Which follow loop owns it: a Stop that leaves it running starts the next, and an older loop's read is dropped. */
  readonly loop?: number;
}

/** /session: what the page knows of the open conversation when it ran, and its size as the host counts it. */
export interface SessionEcho extends EchoStart {
  readonly kind: "session";
  /** Main, or the Ticket's title. */
  readonly who: string;
  readonly model: string | undefined;
  readonly thinkingLevel: string | undefined;
  readonly messages: { readonly user: number; readonly assistant: number; readonly tools: number };
  /** Summed over every answer the page has read. */
  readonly usage: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number; readonly cost: number };
  /** Older entries remain unread, so the counts and sums cover only the part read. */
  readonly partial: boolean;
  /** The conversation's size in tokens (`GET /api/compaction`), once read; null when it has none yet. */
  readonly tokens?: number | null;
  /** Why the size could not be read. */
  readonly sizeError?: string;
  readonly contextWindow: number | undefined;
}

/** What a slash command wrote into its conversation's transcript: on this page only, never sent, gone on a reload. */
export type Echo = CompactEcho | SessionEcho | (EchoStart & { readonly kind: "help" });
