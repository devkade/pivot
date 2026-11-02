/**
 * Gateway 1st milestone, ROUND 3, candidate r3c3: DURABLE-MAX ("conversations are channels, tasks are supervision, entries are the log").
 * Types + signatures only; bodies `not implemented`. Nothing compiled or run. UNVERIFIED = not checkable in the 1.4.0 tarball (no examples/ shipped).
 *
 * SHAPE IN ONE SENTENCE
 *   The Lead is the root conversation and its transcript is the job's event log (gw.* entries); one background anchor task `gw.job` IS the job
 *   (owner of the lane conversation, subagents and delivery tasks; its abort mark IS cancellation); every Lead->Lane message is a gw.down entry
 *   plus an owned `gw.deliver` task; phase = foldJob over (Lead entries, anchor record, Durable inspection), never stored.
 *   ONE small doc (`gw.meta`: ops-conversation id + per-surface egress cursor) is all Durable cannot hold.
 *
 * MODULE MAP (3 packages + plugins; flow readable in <= 3 files)
 *   @gw/protocol  PURE, no I/O: entry kinds, DownMsg/UpMsg, JobFacts/JobView, foldJob, announce, resolveAsk.   (the contract; reusable by bots/external lanes)
 *   @gw/core      Durable binding: job.ts (anchor + deliver tasks, postUp), lead.ts (extension), lane.ts (Durable lane ext + LaneDriver seam),
 *                 egress.ts (pump), gateway.ts (createGateway/start/inspect).
 *   @gw/plugin-*  OUT OF CORE: surfaces, pulse (tick handler), subagent (lane tool), ops-log (file/console), telemetry-sqlite, lane-external, lane-bot (3rd).
 *
 * PI PACKAGES (1.4.0 pinned, experimental)
 *   pi-durable  EVERYTHING stateful: conversations (Lead=root, Lane, ops), submissions(+requestId) as messages/receipts, ownership tree, tasks, sleepUntil,
 *               abort mark, restartLimit/parked, taskGraph/inspect, Tx reads. chord: Context + plugin container. pi-telemetry: HarnessOptions.telemetry,
 *               stored carriers (SubmissionRecord.trace / TaskRecord.trace); sqlite exporter is a plugin.
 */
import type { Static, TSchema } from "typebox";
import type { Context } from "@earendil-works/chord/context";
import type { PluginRef } from "@earendil-works/chord";
import type {
  Extension, Storage, ConversationId, EntryId, TaskId, SubmissionId, JsonObject, Tx, Harness, TaskRecord, SubmissionRecord,
} from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/* ================================================================================================
 * 0. USAGE (spec; the types below are derived from it)
 * ================================================================================================ */

/** 0.1 Host. One storage, one process. Everything optional is a plugin. */
async function hostMain() {
  const gw = createGateway({
    storage, models, model,
    telemetry,                                          // default NOOP => HarnessOptions.telemetry
    tickMs: 30_000,                                     // anchor supervision tick (bookkeeping + pulse hooks). OPEN D8
    plugins: [
      pulse({ silenceAfterMs: 20 * 60_000 }),           // OPEN: interval. plugin = tick handler, core owns the durable timer
      subagent(),                                       // lane tool (Durable's own foreground-subagent pattern); Lead never gets it
      opsLog({ file: "ops.jsonl" }),                    // operator view of the ops conversation + commit stream
      telegramSurface({ token }),                       // exactly one surface
    ],
    // lane omitted => durableLane({model}). External harness later: lane: externalLane(adapter). Bot later: lane: botLane(peer).
  });
  await gw.start();                                     // reopen + resume + announce recovery; NO gateway-specific sweep (Durable resumes the tree)
}

/** 0.2 Plugin author: one object; no Tx, no Harness, no writer. Facts in, optional notice out. */
export const examplePlugin = definePlugin({
  name: "example",
  lane: [/* Durable Extensions for the LANE agent only (tools). Lead's set is separate and closed. */],
  onTick: (view, ev) => (view.phase === "running" && ev.silentMs > 1_200_000 ? { key: `silence:${view.lastUpEntry}`, text: "아직 새 소식이 없어요." } : undefined),
  onEvent: (e) => { /* GatewayEvent from the commit stream: facts only; a throw becomes an ops entry, never blocks core */ },
});

/** 0.3 End-to-end walk: caller action -> where the fact lives afterwards (Durable noun in brackets). */
async function walk(gw: Gateway) {
  // (1) chat      surface "tg:101" -> gw.receive -> Lead.submit({requestId:"tg:101"})                [submission; dedupes on replay]
  // (2) hand off  Lead tool hand_off{title,conditions}: ONE commit (reads first): refuse if a job is open (fold) ; createTask(gw.job, background, owner=Lead conv)
  //               => anchor A ; driver.open(tx) => createConversation(owner=task A)+configure(lane agent) [lane conv L] ;
  //               appendEntry Lead gw.handoff{id:"h:A", brief, context, lane:L} + gw.notice "맡겼어요" ; createTask(gw.deliver, owner=A, {down:"h:A"}).
  //               Tool result: "recorded; delivery pending" (Lead may only claim what is recorded).
  //               gw.deliver runs: lane.submit({input, entry:{kind:"gw.down"}, requestId:"h:A"}) -> outcome received{sub}. "applied" = SubmissionRecord.status placed|done.
  // (3) chat meanwhile: Lead conv is idle/ordinary; the lane is a different conversation; nothing shared.
  // (4) non-blocking ask  lane tool ask{text,blocking:false} -> postUp: Lead gw.ask{id,text,blocking:false} + gw.notice("질문이 있어요") one commit; lane continues.
  //                       fold: phase "awaiting_answer".
  // (5) blocking ask      lane tool ask{blocking:true} -> postUp(gw.ask blocking) + control.terminate => lane run settles "done", lane has NO live task.
  //                       fold: phase "blocked(needs_answer)". Nothing to resume after kill -9 => the wait persists by construction.
  // (6) answer            Lead tool answer_question{text} -> resolveAsk seam -> commit: gw.down{answer,to:askId} + createTask(gw.deliver). deliver submits to lane (followUp) =>
  //                       new lane run. fold: ask answered, phase "running".
  // (7) revise            revise_work -> gw.down{revise} + deliver (steer). Lead section/tool shows "received, not applied" until the lane submission is placed.
  // (8) cancel            Lead tool cancel_work -> harness.abortTask(A) = ONE commit (abort mark). fold: life "cancelled" immediately. Durable aborts owned work bottom-up
  //                       (deliver tasks, lane runs, subagent children), THEN runs A's abort handler: lane.abort() sweep + gw.cancelled + notice + terminal aborted.
  //                       postUp/answer commits read tx.task(A).abortRequested => no late up entry, no new deliver task after the mark (same commit line).
  // (9) kill -9   start(): install extensions -> Harness.open (no resume) -> root -> harness.resume(). Durable restarts: lane generation, tools, deliver tasks
  //               (requestId dedupe), anchor (tick or abort handler). A marked anchor can never run supervise again. Then notice "recovered" if a job is live.
  // (10) done     lane tool finish{text} -> postUp: [gw.notice "끝났어요"] then [gw.result{text}] in ONE commit (ids ascend => egress tells first, then result); terminate.
  //               anchor's next tick sees the result -> terminal completed (bookkeeping only; fold already says done).
  const v = await gw.inspect.job();              // truth: fold
  const h = await gw.inspect.history(v!.job);    // fold of every gw.* prefix of the Lead transcript
}

/* ================================================================================================
 * 1. @gw/protocol : the contract (public, pure). Portable JSON; string ids; no Durable ids as meaning.
 * ================================================================================================ */

export type JobId = string;      // = String(anchor TaskId). The job IS the anchor task.
export type MsgId = string;      // sender-minted, deterministic: "h:<anchor>", "d:<leadToolTaskId>", "u:<laneToolTaskId>", "ext:<ref>:<evt>"
export type Party = "lead" | `lane:${string}` | `bot:${string}`;   // optional on wire; unused in 1st

/** Lead -> Lane. Written as Lead entry kind "gw.down" (data = DownMsg). */
export type DownBody =
  | { kind: "handoff"; brief: Brief; context: string }                // context = verbatim chat digest (OPEN: digest vs fork)
  | { kind: "revise"; conditions: readonly string[]; note?: string }
  | { kind: "answer"; to: MsgId; text: string };
/** cancel is NOT a message: it is the anchor's abort mark (Durable). External lanes get driver.cancel(ref) from the abort handler. */
export interface Brief { title: string; conditions: readonly string[] }
export type DownMsg = { v: 1; id: MsgId; job: JobId; at: number; from?: Party; to?: Party; body: DownBody; laneRef?: JsonObject };

/** Lane -> Lead. Written as Lead entry kinds "gw.ask" | "gw.progress" | "gw.result" | "gw.failed" (data = UpMsg). */
export type UpBody =
  | { kind: "ask"; text: string; blocking: boolean }                  // blocking is declared by the only party that knows: the lane
  | { kind: "progress"; note: string }                                // no percentage field, on purpose
  | { kind: "result"; text: string }
  | { kind: "failed"; cause: string; origin: "lane" | "transport" };
export type UpMsg = { v: 1; id: MsgId; job: JobId; at: number; from?: Party; to?: Party; body: UpBody };
/** `stalled` is deliberately NOT a message: it is derived from Durable inspection (parked/blocked tasks), never stored. */

/** Facts handed to the fold. Gathered by core from Durable (entries since handoff, anchor TaskRecord, inspection, submissions). Pure data. */
export type JobFacts = {
  readonly job: JobId;
  readonly entries: readonly { id: EntryId; kind: string; data: DownMsg | UpMsg | NoticeData | CancelledData }[];   // gw.* only, ascending
  readonly anchor: { abortRequested: boolean; status: "live" | "completed" | "failed" | "aborted" | "faulted"; blocked?: "restart_limit" | "missing_task" | "task_too_old" | "migration_failed"; endedAt?: number };
  readonly deliveries: ReadonlyMap<MsgId, "pending" | "running" | "received" | "refused" | "uncertain" | "parked">;   // gw.deliver task states (Durable task record)
  readonly applied: ReadonlySet<MsgId>;                  // down msgs whose lane SubmissionRecord is placed|done (Durable submission status)
  readonly lane: { alive: "yes" | "no" | "unknown"; parked?: boolean };      // from Durable inspection of tasks in the lane scope; external lanes: driver.evidence
};
export type Phase = "running" | "awaiting_answer" | "blocked" | "done" | "failed" | "cancelled";
export interface Ask { id: MsgId; text: string; blocking: boolean; status: "open" | "answered" | "moot" }
export interface JobView {
  job: JobId;
  life: "open" | "done" | "failed" | "cancelled";
  phase: Phase;
  blockedBy?: { reason: "needs_answer" | "stalled"; asks?: MsgId[]; detail?: string };
  brief: Brief & { revision: number };
  asks: readonly Ask[];
  pendingDown: readonly { msg: MsgId; kind: DownBody["kind"]; state: "recorded" | "received" | "refused" | "uncertain" }[];   // "applied" drops out of the list
  lastUpEntry?: EntryId; lastNote?: string;
  result?: { msg: MsgId; text: string };
  cannotVerify?: { layer: "lane" | "coordination" };      // only where evidence is absent; never stored
}
export type NoticeData = { kind: NoticeKind; text: string; of?: MsgId; first: boolean };
export type CancelledData = { by: "user" | "operator"; laneSwept: boolean };
export type NoticeKind = "handoff_ack" | "ask" | "blocked" | "unblocked" | "progress" | "silence" | "result" | "failed" | "cancelled" | "recovered" | "stalled";

/** THE fold. Pure, total, deterministic; the ONLY definition of "awaiting_answer" vs "blocked".
 *    life  = cancelled  if anchor.abortRequested && no result/failed entry exists BEFORE it (cancel after a result is "too late": result stands; ordering is exact because
 *                       postUp and the abort mark are both commits on the one Session line and postUp reads the mark in its commit)
 *          = done if a gw.result exists, failed if a gw.failed exists, else open
 *    asks  = gw.ask entries; answered by a gw.down{answer,to}; all open asks become moot when life != open
 *    phase (open): any open blocking ask -> blocked(needs_answer)       [lane run ended via ToolControl.terminate: nothing live in Durable, by design]
 *                  else anchor.blocked || lane.parked -> blocked(stalled) [Durable's own restart_limit evidence]
 *                  else any open non-blocking ask -> awaiting_answer ; else running
 *    lane.alive==="unknown" or lane "no" with life open and no open ask -> cannotVerify (never claims "running" without evidence)
 *    revise: latest gw.down{revise} wins, revision++ ; pendingDown from deliveries/applied ; duplicate ids count once. */
export function foldJob(f: JobFacts): JobView { throw new Error("not implemented"); }

/** Notices derived from fold(before) vs fold(after) (pure). Default = templates, no model call, no invented numbers. `voice` plugin may re-word (OPEN D8). */
export function announce(before: JobView | undefined, after: JobView, cause: UpMsg | DownMsg | "tick" | "boot"): readonly NoticeData[] { throw new Error("not implemented"); }

/** Answer-matching SEAM (deferred by decision). Default: the single open ask; else "ambiguous" => tool error so the Lead asks the user. */
export type AskResolution = { ask: MsgId } | "ambiguous" | "none";
export function resolveAsk(open: readonly Ask[], hint?: string): AskResolution { throw new Error("not implemented"); }

/* ================================================================================================
 * 2. @gw/core / job.ts : the job IS a Durable task tree
 * ================================================================================================ */

/** Anchor task `gw.job` (defineTask). Created with {ownership:{kind:"conversation"}, background:true}: Lead abort/idle never touches it (README example-23 anchor pattern).
 *  Owns: the lane conversation (ConversationRecord.owner), every `gw.deliver` task, and through the lane everything the lane runs (generation, tools, subagent children).
 *  Single-writer facts it holds: life outcome (bookkeeping), abort mark (= cancel intent, Durable-owned). It holds NO phase.
 *  phases:
 *    supervise (idempotent, re-entered after every sleep/restart):
 *       facts = runtime.commit(tx => read-only gather) ; v = foldJob(facts)                               // tx reads, not runtime reads, inside the callback
 *       v.life done/failed   -> commit terminal completed{resultEntry}/failed
 *       lane idle && no result && no open blocking ask && no pending deliveries -> postUp(failed{transport,"ended_without_result"}) (strict; OPEN)
 *       plugins.onTick(v, evidence) -> notice requestId = plugin key (dedupe is Durable's)
 *       runtime.sleepUntil(now + tickMs, {phase:"supervise"})                                                // durable timer; also the silence clock
 *  abort handler (runs only AFTER owned work is gone, bottom-up; re-run safe after restart):
 *       laneSwept = lane.abort() (+ driver.cancel(ref) for external) ; commit { appendEntry gw.cancelled + gw.notice("cancelled") ; terminal aborted }
 *  Why a tick at all: nothing in TaskRuntime wakes a task on an arbitrary commit; polling at tickMs costs one tiny commit per tick and gives the silence clock for free. */
export type JobInput = { lead: ConversationId };
export type JobCheckpoint = { phase: "supervise" };
export declare const JobTask: import("@earendil-works/pi-durable").Task<JobInput, JobCheckpoint, { result?: EntryId }, object>;

/** Delivery task `gw.deliver` = A's Relay, but its record IS the receipt. Owner = anchor (so cancel reaps it and the scheduler never starts it after the mark).
 *  Created by the SAME commit as the gw.down entry (atomic intent + executor). Input {job, down}; the message body is read from the entry, not copied.
 *  phases: send -> driver.deliver(down, laneRef, port, memo) ; outcome: completed{state:"received", sub?} | failed{refused} | (at-most-once & rerun after crash) failed{uncertain}.
 *  Durable lane: lane.submit({requestId: down.id}) => replay-safe = no double delivery. Receipt upgrade "applied" is READ from SubmissionRecord.status (placed|done), not written.
 *  FIFO: phase `send` first scans earlier deliver tasks of the job and waits (`waiting on` them) so an answer never overtakes the handoff. */
export type DeliverInput = { job: JobId; down: MsgId; entry: EntryId };
export declare const DeliverTask: import("@earendil-works/pi-durable").Task<DeliverInput, { phase: "send" }, { state: "received" | "refused" | "uncertain"; sub?: SubmissionId }, object>;

/** The ONLY writer of up facts (lane tools and external adapters both come here). One commit, reads before writes (ReadAfterWrite rule):
 *    1 tx.task(anchor).abortRequested -> {ok:false,"cancelled"} (no entry written: cancel is absorbing, race-free)
 *    2 gather facts (tx.scanEntries since handoff) ; dedupe by up.id (scan) ; before = fold
 *    3 appendEntry gw.notice (first) THEN gw.<kind> ; Notices come from announce(before, after) so state-change text is derived, never separately stored.
 *  Idempotent by up.id (lane tools are replay:"safe"). Returns the entry id for correlation. */
export type PostResult = { ok: true; entry: EntryId; duplicate: boolean } | { ok: false; reason: "cancelled" | "job_closed" };
export declare function postUp(session: SessionLike, job: JobId, up: UpMsg): Promise<PostResult>;
type SessionLike = { commit<T>(f: (tx: Tx) => T | Promise<T>, c: Context): Promise<T> };

/* ================================================================================================
 * 3. @gw/core / lead.ts : the Lead (root conversation; closed extension set)
 * ================================================================================================ */

/** Extension "gw.lead": tools hand_off, revise_work, answer_question, cancel_work, job_status ; static section "gw.rules" (ask, never invent; no external actions;
 *  claim only what job_status/tool results say; before reporting state call job_status).  Agent = root({agent:{extensions:[GwLead, ...plugin.lead]}}) => the Lane's tools are
 *  not selectable by the Lead by construction. Tools are thin: one commit (gate: tx.task(anchor).abortRequested, single open job) then return the recorded state.
 *  job_status = foldJob over fresh facts + the last N notices (what the user was told). WHY A TOOL, NOT A SECTION: PromptSection.render only gets committed DOCUMENTS
 *  (PromptInput.read), not entries/tasks. See rationale "Where this breaks". */
export declare const GwLead: Extension;

/* ================================================================================================
 * 4. @gw/core / lane.ts : THE BOUNDARY. Contract = gw.* entries + gw.deliver tasks; a LaneDriver is the one pluggable part.
 * ================================================================================================ */

export interface LaneCaps {
  readonly delivery: "idempotent" | "at-most-once";   // idempotent: deliver may rerun (Durable requestId). at-most-once: rerun => uncertain, never replayed
  readonly execution: "durable" | "external";         // durable: lane execution recovers with our storage. external: only OUR coordination recovers
}
export type Delivered = { state: "received" | "refused" | "uncertain"; sub?: SubmissionId; detail?: string };
export type LaneEvidence = { alive: "yes" | "no" | "unknown"; parked?: boolean; lastActivityAt?: number };
/** The lane's only way back. Wraps postUp; both idempotent by id. No reads, no Tx. */
export interface LanePort { post(job: JobId, up: UpMsg): Promise<PostResult> }

export interface LaneDriver {
  readonly name: string; readonly caps: LaneCaps;
  /** Inside hand_off's commit (tx reads before writes). Create lane resources. Durable lane: createConversation(owner task=anchor)+configure(agent) => laneRef.
   *  External: createTask(`gw.ext.watch`, owner=anchor) that polls the harness (checkpoint = event cursor) and calls port.post(up id "ext:<ref>:<evt>"). */
  open(tx: Tx, a: { job: JobId; anchor: TaskId; lead: ConversationId; brief: Brief }): Promise<JsonObject /* laneRef, stored in gw.handoff */>;
  /** Body of gw.deliver. `memo` = Durable task memo: persist "sending" BEFORE an external call so a rerun can say `uncertain`. */
  deliver(down: DownMsg, laneRef: JsonObject, port: LanePort, ctl: { memo: (k: string, v?: unknown) => Promise<unknown>; signal: AbortSignal }): Promise<Delivered>;
  /** Evidence for fold/pulse. Durable lane: tasks in the lane conversation scope via harness.inspect()/taskGraph. External: its own poll. */
  evidence(laneRef: JsonObject): Promise<LaneEvidence>;
  /** Called by the anchor's abort handler after owned work is gone. Idempotent. Durable lane: lane.abort(). External: best-effort cancel; may not be confirmable. */
  cancel(laneRef: JsonObject): Promise<{ confirmed: boolean }>;
}
export type LaneHost = { readonly harness: Harness; readonly ctx: Context };
export type LaneFactory = (host: LaneHost) => LaneDriver;
export declare function durableLane(o: { model: { provider: string; modelId: string }; laneExtensions?: () => readonly Extension[] }): LaneFactory;

/** Durable lane agent: extension "gw.lane" (private) = tools ask{text,blocking}, progress{note}, finish{text}; replay:"safe"; each = postUp(...) with id "u:<tool taskId>";
 *  ask(blocking) and finish return control:{terminate:true}; a postUp {ok:false} returns an error result telling the model to stop. Plus plugin.lane extensions.
 *  SUBAGENT PLACEMENT: plugin `subagent()` = Durable's foreground subagent tool inside the LANE's extension set. The child conversation is owned by the tool task
 *  (anchor -> lane conv -> generation -> subagent tool -> child conv), created with configure(tx, child, {extensions:{remove:[Subagent, GwLane]}}):
 *  no recursion and no Lead contact are structural (the tools are not selectable), not a rule. Cancel reaps it bottom-up. */
export declare const GwLane: Extension;

/** External-harness lane = a driver, nothing else. Minimal adapter (what the plugin author writes): */
export interface ExternalHarnessAdapter {
  start(a: { job: JobId; brief: Brief; context: string }): Promise<{ ref: string }>;           // may throw => deliver "uncertain" (at-most-once)
  send(ref: string, down: DownMsg): Promise<void>;
  poll(ref: string, cursor: string | undefined): Promise<{ events: { id: string; up: UpBody }[]; next: string; alive: boolean }>;
  cancel(ref: string): Promise<{ confirmed: boolean }>;
}
export declare function externalLane(a: ExternalHarnessAdapter, caps?: Partial<LaneCaps>): LaneFactory;
/** Durable recovers: anchor, deliver tasks, ext.watch task (cursor in its checkpoint), every gw.* entry. The harness's own execution does NOT: if it died, poll => alive:false
 *  => evidence "no" => fold cannotVerify/stalled (Durable never claims it). Receipts for at-most-once sends are the deliver task's outcome (failed{uncertain}), not an "ack". */

/* ================================================================================================
 * 5. The ONE custom doc
 * ================================================================================================ */

/** Session-scope doc `gw.meta` (defineDoc, checkpointWhen: (_v,_o,i) => i.deltasSinceBase >= 50; `type`, not interface). Holds ONLY what Durable has no place for:
 *  - ops:    the id of the write-only "ops" conversation (Durable has no named-conversation registry; ROOT is the Lead)
 *  - cursor: per-Surface "delivered up to this Lead EntryId" (Durable has no outbound delivery tracking; submissions are inbound only)
 *  Single writer: egress.ts (cursor) and gateway.ts at first start (ops). Never read by fold. */
export type GwMeta = { ops: number | null; cursor: { [surface: string]: number } };

/* ================================================================================================
 * 6. plugin.ts / Surface seam (public)
 * ================================================================================================ */

export interface Surface {
  readonly name: string;                                    // namespaces inbound requestIds ("<name>:<id>") and the cursor
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;   // at-least-once; out.id = Lead EntryId string = idempotency key
}
export interface InboundMessage { id: string; text: string; from?: string; at: number }
export interface Outbound { id: string; text: string; of: { entry: EntryId; job?: JobId; msg?: MsgId } }
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }
/** Egress pump (core, private): after each Lead commit (Session.subscribeCommits) read Lead entries > cursor via Conversation.entries (ascending, minEntryId INCLUSIVE => skip the
 *  cursor entry) outside any commit; deliver, in id order: final assistant text (predicate UNVERIFIED), gw.notice, gw.result; then update gw.meta.cursor. Initial cursor = tail. */

export interface TickEvidence { silentMs: number; lane: LaneEvidence }
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "storage.reopen" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; cause?: string }
  | { type: "commit"; seq: number; change: unknown /* CommitChange, narrowed by core to gw-relevant ones */ }      // Durable's commit stream, as-is
  | { type: "transition"; at: number; job: JobId; from?: Phase; to: Phase; cause: MsgId | "tick" | "boot" }       // fold(prefix) vs fold(prefix-1)
  | { type: "egress"; at: number; out: string; surface: string; ok: boolean; ms: number };
export interface GatewayPlugin {
  readonly name: string;
  readonly lead?: readonly Extension[]; readonly lane?: readonly Extension[];
  readonly surface?: Surface;
  readonly voice?: (n: NoticeData, v: JobView) => string;                            // OPEN D8
  readonly onTick?: (v: JobView, ev: TickEvidence) => { key: string; text: string } | undefined;   // notice dedupe = Durable requestId `tick:<key>`
  readonly onEvent?: (e: GatewayEvent) => void;
  start?(api: { readonly signal: AbortSignal; view(job?: JobId): Promise<JobView | undefined> }): void | Promise<void>;
}
export declare function definePlugin(p: GatewayPlugin): PluginRef;     // hides chord facet; exact chord `local(...)` shape UNVERIFIED (as rounds 1-2)

/* ================================================================================================
 * 7. gateway.ts
 * ================================================================================================ */

export interface GatewayOptions {
  storage: Storage; models: unknown /* pi-ai Models; import path UNVERIFIED */; model: { provider: string; modelId: string };
  plugins: readonly PluginRef[]; lane?: LaneFactory; telemetry?: TelemetryContext; tickMs?: number; now?: () => number;
}
export interface Gateway {
  /** Idempotent. 1 chord load plugins  2 registry.install(GwLead, GwLane, JobTask, DeliverTask, plugin exts)  [Durable stores NAMES only]  3 Harness.open(storage,
   *  {registry, telemetry, onReport})  WITHOUT resume  4 root(Lead, extensions:[GwLead,...])  5 ensure gw.meta.ops  6 harness.resume()  7 surface.start + egress pump
   *  8 ops entry "start"/"recover"; notice "recovered:<boot>" only if a job is live.  There is no sweep and no attach: the tree resumes itself. */
  start(): Promise<{ reopened: boolean; job?: { job: JobId; phase: Phase } }>;
  receive(m: InboundMessage): Promise<void>;       // span gw.inbound ; Lead.submit({type:"input", content, requestId:`${surface}:${m.id}`})
  stop(): Promise<void>;
  readonly inspect: {
    job(id?: JobId): Promise<JobView | undefined>;                                  // truth
    history(id: JobId): Promise<readonly { entry: EntryId; at: number; from?: Phase; to: Phase }[]>;   // fold per gw.* prefix: cannot disagree with truth
    tree(): Promise<unknown /* Harness.taskGraph() slice under the anchor: tasks, conversations, abort marks, blocked reasons */>;
    ops(from?: EntryId): Promise<readonly { entry: EntryId; data: GatewayEvent }[]>;   // ops conversation, paged
  };
}
export declare function createGateway(o: GatewayOptions): Gateway;
/** onReport(error, info): task_parked/task_faulted on a job-tree task => ops entry + notice "stalled" (requestId `parked:<task id>`); Harness `closed` => reopen loop (steps 3-7). */

declare const storage: Storage, models: unknown, model: { provider: string; modelId: string }, telemetry: TelemetryContext;
declare function pulse(o: { silenceAfterMs: number }): PluginRef; declare function subagent(): PluginRef;
declare function opsLog(o: { file: string }): PluginRef; declare function telegramSurface(o: { token: string }): PluginRef;
