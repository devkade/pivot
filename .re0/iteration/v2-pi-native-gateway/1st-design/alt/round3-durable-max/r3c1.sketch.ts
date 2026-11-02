/**
 * Gateway 1st milestone, ROUND 3 (Durable-max), candidate r3c1: "THE JOB IS A DURABLE TASK".
 * Types + signatures + pseudocode. Bodies are `not implemented`. Nothing compiled or run. UNVERIFIED items are tagged [UNVERIFIED n] (see rationale "Open questions").
 *
 * SHAPE IN ONE SENTENCE
 *   One job = one Durable task `gw.job` (owns the lane conversation, only writer of job state); one question = one child task `gw.ask`;
 *   every notification is a submission into the Lead's own inbox with a deterministic requestId; so Durable's task graph, inbox, transcripts
 *   and task records ARE the ledger, "blocked" is Durable's `waiting`, "waiting for answer" is a live non-blocking `gw.ask`, and our own code is
 *   2 task kinds + 1 task doc + 4 entry kinds + 8 tools + one pure `deriveView` + a Surface seam.
 *
 * DURABLE FACTS USED (verified in dist/*.d.ts + README unless tagged): Tx.entry is a READ (write = tx.appendEntry); outside a commit read transcripts
 *   with Conversation.entries + Page cursor (minEntryId INCLUSIVE); doc roots are JsonObject => `type`; never await runtime reads inside a commit callback;
 *   settle values done|unanswered; SubmissionRecord.answer is an EntryId; abortTask only schedules the abort (but WRITES the durable abort mark);
 *   ToolControl.terminate ends a run settled done; requestId dedupe is per conversation; a task finishing while owned work is live is `completing`;
 *   abort is bottom-up; TaskOptions.trace inherits the creator's carrier; `write` submissions of only {kind,data} append at once and never wake the model;
 *   Tx.createTask(options.ownership task) defaults conversationId to the owner's; ConversationRecord.owner = {conversationId, taskId}.
 *
 * MODULE MAP (<= 3 hops from gateway.ts). Public = index.ts re-exports of contract.ts, plugin.ts, gateway.ts ONLY.
 *   contract.ts  PUBLIC   domain types: DownMsg/UpMsg (the Lead<->Lane vocabulary, bot-reusable), JobView, LaneDriver, LanePort. No Durable types.
 *   view.ts      PRIVATE  pure `deriveView(facts)`: the ONLY place the words running / waiting_for_answer / blocked / cannot_verify are computed.
 *   job.ts       PRIVATE  Task `gw.job` (+ its abort). Supervisor of the lane. Only writer of job state.
 *   ask.ts       PRIVATE  Task `gw.ask` + task doc `gw.ask.slot`. One question's lifecycle. Only writer of ask state.
 *   lead.ts      PRIVATE  Extension "gw.lead": tools hand_off, revise_work, answer_question, cancel_work, job_status + static rules section.
 *   lanes/durable.ts PRIVATE-default  LaneDriver over a Durable conversation + Extension "gw.lane": tools ask, progress, finish.
 *   gateway.ts   PUBLIC   createGateway/start/receive/stop/inspect; egress; boot order. plugin.ts PUBLIC GatewayPlugin/Surface/definePlugin.
 *   plugins/*    OUT OF CORE: pulse (silence), opsLog, sqliteTelemetry, subagent, cliSurface, telegramSurface.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Extension, Storage, ConversationId, EntryId, TaskId, SubmissionId, Task, JsonObject, ModelRef } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/* ====================================================================================================
 * 0. USAGE (the spec; types below are derived from it)
 * ==================================================================================================== */

/** 0.1 Host. Durable is hidden behind Gateway options: the host passes a Storage and models, nothing else of Durable. */
async function hostMain(storage: Storage, models: unknown, model: ModelRef, telemetry: TelemetryContext) {
  const gw = createGateway({
    storage, models, model, telemetry,
    plugins: [
      pulse({ silenceAfterMs: 20 * 60_000 }),   // companion task of each job (OPEN interval, plugin config)
      subagent(),                                // lane tool; recursion removed structurally
      opsLog({ file: "ops.jsonl" }),             // operator: commits/reports/ops as JSON lines (observability only)
      telegramSurface({ token: "..." }),         // exactly one surface
    ],
    // lane: omitted => durableLane(). D5 swap = one argument: `lane: externalHarnessLane(...)` (a LaneDriver).
  });
  await gw.start();      // StartReport; announces recovery to the user if a job is live
}

/** 0.2 Plugin author. One object. No Tx, no Harness. Durable `Extension`s ARE the plugin payload (tools/sections/hooks/tasks). */
export const examplePlugin = definePlugin({
  name: "example",
  lane: [/* Durable Extension for the Lane agent (e.g. web tools) */],
  lead: [/* Durable Extension for the Lead agent (read-only sections, never work tools) */],
  jobTasks: (job) => [/* { task, input }: companion Durable tasks created as CHILDREN of the job in its start commit */],
  notify: "model",                               // OPEN D8: "model" (Lead voices the report) | "template" (display-only write entries)
  onEvent: (e: GatewayEvent) => { /* facts only; never blocks core */ },
});

/** 0.3 End-to-end walk. What exists in Durable after each step (nothing else is stored by us).
 *  (1) chat       surface.receive -> Lead.submit({type:input, requestId:"tg:101", entry:{kind:"gw.user"}}) under span gw.inbound.
 *  (2) hand off   Lead calls hand_off. ONE tool commit: reject if a live gw.job exists (D2; atomic), else createTask(gw.job,{title,brief,recent,key:callId},
 *                 {ownership:conversation, background:true}). Lead keeps chatting (background: its idle/abort never touch the job).
 *                 job `start` phase: createConversation(owner=job) + configure(lane agent) + companions; `drive`: driver.send(handoff, id "handoff:<job>").
 *  (3) ask, NON-blocking  lane tool ask{blocking:false}: commit creates `gw.ask` (child of job, in Lead conv) + its slot doc; tool returns "recorded, keep going".
 *                 ask task `open` announces to Lead (submit input kind gw.report, requestId "ask:<askId>"; Lead voices it).  View: job running + live ask => waiting_for_answer.
 *  (4) ask, BLOCKING      same, blocking:true, tool returns control.terminate => lane run ends. job `drive`: lane idle, no result, live blocking ask =>
 *                 report "blocked:<job>:<ask>" then commit {status:"waiting", on:[ask]}. View: job.status waiting => blocked(needs_answer). Chat continues.
 *  (5) answer     Lead answer_question{text}: ONE commit = {check job live & not abort-marked, write slot{answer}, appendEntry(Lead,{kind:"gw.answer"})}.
 *                 ask task wakes (watchDoc), `deliver`: driver.send(answer, id "ans:<ask>") -> lane input (steer; starts a run if idle), ask completes ->
 *                 job (waiting on it) resumes at `drive`. Non-blocking: steer joins the running run; job never left `running`.
 *  (6) revise     revise_work: driver.send(revise,"rev:<callId>") (steer; lane idle => new run) THEN release any live blocking ask (slot{released}) so the job resumes.
 *  (7) cancel     cancel_work: harness.abortTask(job). The durable abort mark is THE cancel fact. Bottom-up: asks, companions, lane tasks abort; job `abort`
 *                 handler commits {tombstone(lane), terminal aborted}. Late tool calls from the lane fail their atomic liveness check. Outputs remain in the lane transcript.
 *  (8) kill -9    start(): install extensions (names only stored) -> Harness.open -> resume(). Durable resumes: job (abort-marked => abort handler, never run),
 *                 asks (re-await slot), lane generation/tools (replay:"safe" tools rerun, requestId dedupes every effect). Then report "recovered".
 *  (9) completion lane finish{text}: commit appends lane entry gw.result + terminate. job `drive`: idle + result => `finish` phase: abort asks/companions,
 *                 tombstone lane, submit report "done:<job>" THEN report "result:<job>" (inbox FIFO => "tell first, then result"), commit terminal completed{result}.
 */

/* ====================================================================================================
 * 1. contract.ts (PUBLIC): the Lead<->Lane vocabulary. Domain only. Bot-to-bot reuses these types unchanged (D4).
 * ==================================================================================================== */

export type JobId = string;      // = the job task id, stringified. No separate id space. D2: lifting "one live job" removes ONE check in hand_off.
export type AskId = string;      // = the ask task id.

/** Down (Lead -> Lane). Each carries a deterministic id used as the idempotency key (Durable requestId). `cancel` is not a message: it is abortTask(job). */
export type DownMsg =
  | { kind: "handoff"; id: string; title: string; brief: string; recent: string }
  | { kind: "revise"; id: string; conditions: string }
  | { kind: "answer"; id: string; ask: AskId; text: string };

/** Up (Lane -> Lead), through LanePort. No up log: each up message becomes a Durable object (ask task / Lead report input / lane result entry). */
export type UpMsg =
  | { kind: "ask"; id: string; text: string; blocking: boolean }
  | { kind: "progress"; id: string; note: string }
  | { kind: "result"; id: string; text: string }
  | { kind: "failed"; id: string; reason: string };

export type LaneCaps = {
  /** send() with the same msg.id is safe to repeat. Durable lane: true (requestId). External: declared by the adapter. */
  readonly idempotentSend: boolean;
  /** Our process crash also recovers the lane's EXECUTION (Durable lane) vs only our coordination (external harness). */
  readonly executionRecovers: boolean;
};
export type LaneState = { busy: boolean | "unknown"; result?: string; failure?: string };

/** The ONLY thing job.ts / ask.ts / lead.ts know about the lane. Durable stays in lanes/durable.ts. [Four methods; ONE default impl in 1st.] */
export interface LaneDriver {
  readonly caps: LaneCaps;
  /** Create the lane for `job` inside the caller's start commit (Durable: createConversation(owner=job)+configure). Returns an opaque ref stored in the job checkpoint. */
  prepare(tx: unknown, job: JobId): Promise<string>;
  /** Deliver ONE down message. Idempotent by msg.id when caps.idempotentSend; else the job checkpoint prevents a blind resend ("uncertain", never replayed). */
  send(ref: string, msg: DownMsg, ctx: Context): Promise<"accepted" | "uncertain">;
  /** Settled facts about the lane right now (Durable: waitForIdle done? + queued/placed submissions + gw.result entry + unanswered submission). */
  settled(ref: string, ctx: Context): Promise<LaneState>;
  /** Park until the lane may have changed (Durable: conversation.waitForIdle). External: poll/subscribe. */
  untilQuiet(ref: string, ctx: Context): Promise<void>;
  /** Make the lane unable to act again, in the SAME commit as the job's terminal state (Durable: configure(model:null) => no_model) [UNVERIFIED 3]. */
  tombstone(tx: unknown, ref: string): Promise<void>;
}
/** The lane's ONLY way back. In-process (Durable lane tools) or over a wire (external harness shim / peer bot). Idempotent by msg.id. */
export interface LanePort {
  post(job: JobId, up: UpMsg): Promise<{ accepted: boolean; why?: "job_not_live" | "blocking_ask_open" }>;
}

export type AskView = { id: AskId; text: string; blocking: boolean; openedAt?: number };
/** Words the Lead may say. Derived by deriveView from Durable records, never stored. */
export type JobView = {
  id: JobId; title: string;
  phase:
    | { kind: "running" }                                                   // job running, no live ask
    | { kind: "waiting_for_answer"; asks: readonly AskView[] }              // job running, live NON-blocking ask(s); lane keeps working
    | { kind: "blocked"; why: "needs_answer"; ask: AskView }                // job status waiting on a blocking ask
    | { kind: "blocked"; why: "parked" | "missing_extension" | "ended_without_result"; detail?: string }
    | { kind: "done"; result: string } | { kind: "failed"; reason: string }
    | { kind: "cancelled"; settled: boolean }                               // settled=false: abort mark written, cascade still draining
    | { kind: "cannot_verify"; layer: "storage" | "lane" | "surface"; why: string };
  startedAt?: number; endedAt?: number; restarts?: number;                  // from the Durable task record (Session-stamped)
};

/* ====================================================================================================
 * 2. view.ts (PRIVATE): single owner of the state vocabulary. Pure. Table-test it.
 * ==================================================================================================== */

/** Facts are READS of Durable records; the Lead's job_status tool, the pulse plugin and gateway.inspect all call the same readFacts+deriveView. */
export type JobFacts = {
  job: { status: "pending" | "running" | "waiting" | "sleeping" | "completing" | "terminal"; abortRequested: boolean; restarts?: number;
         outcome?: { status: "completed" | "failed" | "aborted" | "faulted" | "orphaned"; result?: string; error?: string }; startedAt?: number; endedAt?: number;
         title: string; waitingOn?: readonly string[] } | undefined;
  asks: readonly (AskView & { live: boolean })[];
  inspection: { kind: "ok"; blocked?: "missing_task" | "task_too_old" | "migration_failed" | "restart_limit" } | { kind: "unreadable"; why: string };
  lane: LaneState;
};
declare function readFacts(reader: FactsReader, job: JobId): Promise<JobFacts>;
/** Rules (first match wins):
 *   job undefined                       -> cannot_verify(storage)         (never "done": absence proves nothing)
 *   inspection unreadable               -> cannot_verify(storage)
 *   outcome completed                   -> done ; failed|faulted|orphaned -> failed ; aborted -> cancelled(settled:true)
 *   abortRequested && !terminal         -> cancelled(settled:false)       (the durable abort mark IS cancellation; no resurrection)
 *   inspection.blocked restart_limit    -> blocked(parked) ; missing_task|task_too_old|migration_failed -> blocked(missing_extension)
 *   job.status waiting                  -> blocked(needs_answer, the blocking ask in waitingOn)
 *   lane.busy "unknown" && job running  -> cannot_verify(lane)
 *   live non-blocking asks              -> waiting_for_answer ; else running
 */
declare function deriveView(f: JobFacts): JobView;
/** Reads go through the Storage the host already owns + harness.inspect() (live tasks/submissions). No extra commit, no cache. [UNVERIFIED 7] */
export interface FactsReader { storage: Storage; inspect(ctx: Context): Promise<unknown /* HarnessInspection */>; driver: LaneDriver }

/* ====================================================================================================
 * 3. job.ts (PRIVATE): Task `gw.job`. Owner of the lane conversation. Terminal outcome = job result. Only writer of job state.
 * ==================================================================================================== */

export type JobInput = { title: string; brief: string; recent: string; key: string /* hand_off callId: dedupe */; lead: ConversationId };
export type JobResult = { text: string };
export type JobCheckpoint =
  | { phase: "start" }
  | { phase: "drive"; lane: string; sent: boolean }       // sent: handoff already given to driver (matters only for non-idempotent external lanes)
  | { phase: "finish"; lane: string; result: string }
  | { phase: "fail"; lane: string; reason: string };
declare const GwJob: Task<JobInput, JobCheckpoint, JobResult, object>;   // defineTask({name:"gw.job", version:1, ...}); background:true at creation
/* pseudocode
 *  start:  runtime.commit(tx => { lane = driver.prepare(tx, self); for c of plugins.jobTasks(self): tx.createTask(c.task, c.input, {ownership:{kind:"task",taskId:self}});
 *                                 return {status:"running", checkpoint:{phase:"drive", lane, sent:false}} })
 *  drive:  if !sent: r = driver.send(lane, handoff{id:"handoff:"+self}); if r=="uncertain" && !caps.idempotentSend: commit {phase:"fail",reason:"handoff_uncertain"}
 *                    commit checkpoint sent:true                                   // rerun after crash: Durable requestId dedupes (idempotent lanes)
 *          loop: driver.untilQuiet(lane); s = driver.settled(lane)                 // event-driven (waitForIdle), no polling
 *                if s.result != null     -> checkpoint finish
 *                if s.failure != null    -> checkpoint fail
 *                if s.busy               -> continue
 *                blocking = live gw.ask of self with blocking
 *                if blocking             -> report(blocked); commit {status:"waiting", on:[blocking.id], policy:"allSettled", checkpoint:{phase:"drive",lane,sent:true}}  // resumes here
 *                else                    -> checkpoint fail("ended_without_result")   // strict. OPEN: accept last assistant text
 *  finish: for t of runtime.ownedTasks() if live: runtime.abortOwned(t)             // dismiss open asks + companions; else `completing` would hang
 *          report("done:"+self), report("result:"+self, text)                       // requestIds; inbox FIFO orders them
 *          runtime.commit(tx => { driver.tombstone(tx, lane); return terminal completed{text} })
 *  fail:   same shape; terminal failed{message}
 *  abort:  (runs only after owned work is aborted bottom-up) runtime.commit(tx => { driver.tombstone(tx, lane); terminal aborted })
 *  restart: nothing special. A rerun phase repeats idempotent effects. An abort-marked job never runs `drive` again (Durable rule): NO RESURRECTION.
 */

/* ====================================================================================================
 * 4. ask.ts (PRIVATE): Task `gw.ask` + task doc `gw.ask.slot`. A question's whole life. Child of the job, living in the Lead conversation.
 * ==================================================================================================== */

export type AskInput = { job: JobId; text: string; blocking: boolean; key: string /* lane tool callId: dedupe */ };
export type AskResult = { how: "answered" | "released" };
/** Task-scoped doc (JsonObject => `type`). The ONLY own mutable document. It exists because a Durable task can receive an external event only
 *  through a doc/commit, a task end, a submission or a timer. Writer = Lead (answer_question / revise_work). Reader = the ask task. */
export type AskSlot = { answer?: { text: string; at: number }; released?: boolean };
declare const GwAsk: Task<AskInput, { phase: "open" } | { phase: "deliver"; slot: AskSlot }, AskResult, object>;
/* pseudocode
 *  open:    lead.submit({type:"input", entry:{kind:"gw.report", data:{kind:"ask", ask:self, blocking}}, content:askReportText, requestId:"ask:"+self, whenBusy:"followUp"})
 *           w = runtime.watchDoc(AskSlot, self)  (doc created in the same commit as this task)  ; await first value with answer|released  (or runtime.signal)
 *           commit checkpoint deliver{slot}
 *  deliver: if slot.answer: driver.send(lane, answer{id:"ans:"+self, ask:self, text})   // idempotent; steer into running lane, or starts a run on an idle one
 *           commit terminal completed{how}
 *  abort:   commit terminal aborted                                                       // cascade from job abort; never delivers after cancel
 */

/** Answer-matching SEAM (deferred by decision): default = the single live ask; else "ambiguous" => tool error so the Lead asks the user. */
export type AskResolution = { ask: AskId } | "ambiguous" | "none";
declare function resolveAsk(live: readonly AskView[], hint?: string): AskResolution;

/* ====================================================================================================
 * 5. lead.ts (PRIVATE): Extension "gw.lead". The Lead's extension set is CLOSED (configure({extensions:[...]}) with exactly these + plugin.lead): no work tools.
 * ==================================================================================================== */

/** All tools are replay:"safe": every effect is requestId-, key- or commit-guarded. Each returns what Durable states, never a claim:
 *    hand_off{title, brief}   -> {job} | {rejected:"a job is live"}          one commit: live-job check + createTask(gw.job, ..., {ownership:conversation, background:true})
 *    revise_work{conditions}  -> {submission: "queued"|"placed"|"refused:not_live"}   send(revise) then release blocking ask
 *    answer_question{text, ask?} -> {ask}|{error:"ambiguous"|"none"|"job_not_live"}   one commit (see walk 5)
 *    cancel_work{}            -> {cancel:"marked"|"terminal"}                abortTask(job)
 *    job_status{}             -> JobView                                     readFacts + deriveView at call time ("real state", not memory)
 *  Section "gw.rules" (STATIC text, so no per-turn cache churn): ask, don't invent; no external actions; call job_status before saying anything about
 *  progress; claim only what a tool returned; on a gw.report input: tell the user briefly; for kind result present the text verbatim. */
declare const leadExtension: (deps: CoreDeps) => Extension;

/* ====================================================================================================
 * 6. lanes/durable.ts (PRIVATE default) : LaneDriver over a Durable conversation + Extension "gw.lane"
 * ==================================================================================================== */

declare function durableLane(o: { model: ModelRef; extensions?: () => readonly Extension[] }): LaneFactory;
/* DurableLane mapping (this file is the ONLY place that says conversation / submit / waitForIdle):
 *   prepare   tx.createConversation({ownership:{kind:"task", taskId:job}}); configure(tx, lane, {model, extensions:[gw.lane, ...plugin.lane], instructions})
 *   send      handoff/revise/answer -> handle.submit({type:"input", content, whenBusy:"steer", requestId: msg.id, entry:{kind:"gw."+msg.kind}})
 *   settled   not busy := no queued|placed submission in lane (Storage.scanSubmissions) AND waitForIdle resolved; result := newest `gw.result` entry (scan);
 *             failure := newest lane submission settled `unanswered` with a model reason
 *   tombstone configure(tx, lane, {model:null}) => later submits settle unanswered(no_model) [UNVERIFIED 3]
 *  Lane tools (callers:["model"], replay:"safe"; each one first checks, IN ITS COMMIT, that the lane's owner job is live and not abort-marked via tx.conversation(lane).owner.taskId):
 *   ask{text, blocking}   one commit: dedupe by key=callId, refuse 2nd blocking ask, createTask(gw.ask,{job,...},{ownership:{kind:"task",taskId:job}}) + tx.doc(AskSlot, ask);
 *                         blocking => control:{terminate:true}
 *   progress{note}        lead.submit(report kind progress, requestId:"progress:"+api.callId)
 *   finish{text}          one commit: appendEntry(lane,{kind:"gw.result",data:{text,at:api.now()}}) once; control:{terminate:true}
 */
export type LaneFactory = (host: { readonly harness: unknown }) => LaneDriver;

/* ====================================================================================================
 * 7. plugin.ts + gateway.ts (PUBLIC)
 * ==================================================================================================== */

export interface Surface {
  readonly name: string;                                               // namespaces inbound requestIds
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  /** At-least-once. out.id is the stable idempotency key (the Lead answer EntryId). "unknown" => retry once. */
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;
}
export type InboundMessage = { id: string; text: string; from?: string; at: number };
export type Outbound = { id: string; text: string; cause: { submission: string; job?: JobId } };
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }

export type GatewayEvent =                                              // OBSERVABILITY ONLY, derived from Session.subscribeCommits/subscribeClose/onReport. Never read back.
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "storage.reopen" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; cause?: string }
  | { type: "task"; at: number; task: string; kind: string; status: string; seq: number }   // every task write seen in a commit (Durable keeps only the LATEST record)
  | { type: "entry"; at: number; conversation: string; kind: string; entry: string }
  | { type: "egress"; at: number; out: string; ok: boolean; ms: number };

export interface GatewayPlugin {
  readonly name: string;
  readonly lead?: readonly Extension[];
  readonly lane?: readonly Extension[];
  /** Companion Durable tasks created as CHILDREN of every job in its start commit: they die with cancel, drain at finish. */
  readonly jobTasks?: (job: JobId) => readonly { task: Task<any, any, any, any>; input: JsonObject }[];
  readonly surface?: Surface;
  readonly notify?: "model" | "template";
  readonly onEvent?: (e: GatewayEvent) => void;
}
export type PluginRef = GatewayPlugin;                                    // Chord facet loading NOT used in 1st [UNVERIFIED 10]; Chord = Context + telemetry traceIn
declare function definePlugin(p: GatewayPlugin): PluginRef;

export type GatewayOptions = { storage: Storage; models: unknown; model: ModelRef; plugins: readonly PluginRef[]; lane?: LaneFactory; telemetry?: TelemetryContext; now?: () => number };
export interface Gateway {
  /** Idempotent. 1 install extensions (Durable stores NAMES only) 2 Harness.open({registry,telemetry,onReport,conversationCreated?}) 3 ensure Lead = root conversation
   *  configured with the CLOSED extension list 4 harness.resume() 5 attach egress (subscribeCommits + catch-up from `gw.delivered`) 6 surface.start
   *  7 if a job is live: report "recovered:<bootId>". Durable does all job/ask/lane resumption; there is no sweep. */
  start(): Promise<StartReport>;
  receive(m: InboundMessage): Promise<void>;                              // span gw.inbound{surface,id}; Lead.submit(requestId: surface+":"+id)
  stop(): Promise<void>;
  readonly inspect: {
    job(id?: JobId): Promise<JobView | undefined>;                        // readFacts+deriveView
    jobs(): Promise<readonly JobView[]>;                                  // scanTasks(kind gw.job) including terminal: durable history of jobs
    asks(job: JobId): Promise<readonly AskView[]>;                        // scanTasks(kind gw.ask): question history with startedAt/endedAt
    transcript(conv: "lead" | JobId): AsyncIterable<unknown>;             // Conversation.entries pages; gw.* kinds are the readable ledger
  };
}
export type StartReport = { reopened: boolean; live: JobView | undefined };
declare function createGateway(o: GatewayOptions): Gateway;

/** Egress (private). On each commit publication: for each `submission` change with conversationId == Lead, status done, answer EntryId > cursor:
 *  read the answer entry (outside the commit), Surface.deliver, then Lead write {kind:"gw.delivered", data:{upTo:answer}} (display-only, the cursor, also operator history).
 *  Catch-up at start: Storage.scanSubmissions({conversationId:lead,status:"done"}) ascending, skip <= cursor. `unanswered` => short template text. NO "final assistant text" predicate needed:
 *  Durable already names the answer entry. Every Lead reply (user chat, ask, blocked, progress, done, result, recovered) takes this one path. */
declare function egress(): Promise<void>;

/** Report builder shared by job/ask/lane tools/plugins. ONE function = one wording owner (OPEN D8). `notify:"template"` writes a display-only entry instead of an input. */
declare function report(lead: ConversationId, r: { kind: "ask" | "blocked" | "progress" | "done" | "result" | "silence" | "recovered"; id: string; facts: JobView; text?: string }, ctx: Context): Promise<void>;
/** requestId rule: "<kind>:<durable id>" => replay, restart and double-run of any caller yield ONE Lead input. */

type CoreDeps = { driver: LaneDriver; harness: unknown; now: () => number; plugins: readonly PluginRef[] };
declare function pulse(o: { silenceAfterMs: number }): PluginRef;       // jobTasks: gw.pulse {job}; checkpoint {seen: lane tail EntryId}; sleepUntil(now+N); if tail unchanged => report silence "silence:<job>:<seen>" with deriveView facts
declare function subagent(): PluginRef;                                  // lane tool; child conversation owned by the tool task; configure(child,{extensions:{remove:[subagent, gw.lane]}}) => no recursion, no Lead contact
declare function opsLog(o: { file: string }): PluginRef;
declare function telegramSurface(o: { token: string }): PluginRef;
