/**
 * Gateway 1st milestone: DESIGN SKETCH (B, Durable-max). Types + signatures only; bodies are `not implemented`. Nothing compiled.
 * Status: synthesized from round-3 candidate r3c2 (base) + grafts (r3c1, r3c3, round-2 A) + user decisions + faux experiments (./spikes).
 * Requirements: ../re0-memo.md "1st: 대화하며 작업을 맡기고 동시에 굴리기". Rationale and diagrams: ./rationale.md.
 *
 * SHAPE IN ONE SENTENCE
 *   One Lead conversation (chief-of-staff, whole context) delegates any number of jobs; each job is ONE Durable background task that owns its Lane
 *   conversation (which may own Subagents); the Lane's typed transcript entries are the message log, Durable submissions are the delivery receipts,
 *   the job task is the only code that pushes into the Lead and the only code that verifies done-signals, and job state is a pure view over Durable records.
 *   There is no gateway-owned state document.
 *
 * MODULE MAP (core = 6 files; plugins outside)
 *   contract.ts  PUBLIC  entry vocabulary (Down/Up data), Brief + DoneSignal, JobView, viewJob (pure), Voice. No I/O.
 *   job.ts       PRIVATE Durable task kinds `gw.job` and `gw.egress`; readFacts; the push policy. Only writer into the Lead besides the Lead's own run.
 *   verify.ts    PRIVATE deterministic done-signal checker (file signals in core; other kinds are plugin checkers).
 *   lead.ts      PRIVATE Durable extension "gw.lead": hand_off, revise_job, answer_question, cancel_job, job_status + section "gw.rules". No work tools.
 *   lane.ts      PUBLIC  LaneDriver (D5 seam) + default durableLane + extension "gw.lane" (ask, progress, claim_done).
 *   gateway.ts   PUBLIC  createGateway / start / receive (commands + steer) / stop / inspect; boot order; onReport routing.
 *   plugin.ts    PUBLIC  GatewayPlugin, Surface, Command, SignalChecker, Policy, definePlugin.
 *   plugins/*    consoleOpsLog, sqliteTelemetry, subagent (lane tool), discordSurface | cliSurface, jobsCommand, commandSignal, externalHarnessLane (future)
 *
 * RULES FROM EXPERIMENTS (./spikes, faux provider; see ./compare-A-vs-durable-max.md "실험 결과")
 *   R1 exp1: `terminate` ends a run only when EVERY call of the round terminates => "blocked" is derived from an OPEN BLOCKING ASK ENTRY, never from "the lane run ended".
 *   R2 exp2: a submit into the lane of a TERMINAL job runs the model => the job's terminal commits (done, failed, aborted) tombstone the lane agent.
 *   R3 exp3: a phase that waits in memory is parked after 5 SIGKILLs (restart_limit) => the job watches by short durable sleeps (status "sleeping"), never a long in-phase wait.
 *   R4 exp4: Lead `root.abort()` leaves background jobs alive (sleeping, no mark) but WITHDRAWS queued Lead inputs => /cancel reports withdrawn inputs.
 *   R5 exp5: steer while the Lead is in a tool round joins that run (one answer); while it writes a tool-less answer, the steer is answered after it.
 *
 * DURABLE FACTS relied on (README/.d.ts 1.4.0 unless UNVERIFIED): requestId dedupes per conversation; input `entry:{kind,data}`; write submissions with `model`
 * wait for the next boundary and do not start a run; kind+data-only writes append at once and are invisible to the model; abort mark rejects run commits;
 * abort is bottom-up and the handler runs after owned work; background tasks are a boundary for the owner's abort/idle; sleeping survives restart;
 * restartLimit parks with task_parked; stored trace carriers on submissions/tasks; sections read documents only; Tx.entry is a READ (writes = tx.appendEntry);
 * SubmissionRecord.answer is an EntryId; doc roots are JsonObject (use `type`); never await runtime reads inside a commit callback.
 */

import type { Context } from "@earendil-works/chord/context";
import type { PluginRef } from "@earendil-works/chord";
import type { ConversationId, ConversationView, EntryId, Extension, Harness, JsonObject, ReportInfo, Storage, TaskId, TaskRecord } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/* ====================================================================================================
 * 0. USAGE (the spec; types below are derived from it)
 * ==================================================================================================== */

/** 0.1 Host. One storage, one process. */
async function hostMain() {
  const gateway = createGateway({
    storage, models, model,
    telemetry: sqliteTelemetryCtx,
    plugins: [
      discordSurface({ channel }),      // first surface candidate (evidence: Dori threads); exactly one surface plugin in 1st
      subagent(),                       // gives the LANE a `subagent` tool; the Lead never gets it
      commandSignal({ allow: ["grep", "test"] }),   // OPEN: command done-signals live in a plugin with an allowlist
      jobsCommand(),                    // `/jobs`: deterministic status reply while the Lead is busy
      consoleOpsLog(),
    ],
    policy: { progressCoalesceMs: 15 * 60_000, silenceAfterMs: 15 * 60_000, maxConcurrentJobs: Infinity, pollMs: 5_000 },
  });
  await gateway.start();
}

/** 0.2 Plugin author: one object. No Tx, no Harness, no way to write job state. */
export const exampleTool = definePlugin({ name: "example", lane: [/* Durable Extensions for the LANE agent */] });

/** 0.3 End-to-end walk (each step names the Durable object that is written).
 *  (1) chat       Surface -> receive({id, thread, text}) -> not a command -> Lead.submit({input, whenBusy:"steer", requestId:`in:${surface}:${id}`,
 *                 entry:{kind:"gw.user", data:{surface, thread}}}). Durable stores a trace carrier on the submission.
 *  (2) hand off   Lead model calls hand_off{title, goal, constraints, output, done:[{kind:"file", path, check:"exists"}], group?}. Missing/unclear done
 *                 signals => the Lead asks the user first (rule in gw.rules). Tool commit: createTask(gw.job, {key, brief, origin, group}, {background:true})
 *                 + kind/data-only Lead entry gw.note{handoff} (operator history). Several hand_off calls in one Lead run = fan-out; no one-job check.
 *  (3) job        setup: lane = createConversation(owner = job task) + configure(lane agent: gw.lane + plugin lane extensions, explicit array)
 *                 handoff: lane.submit({input: brief + context digest, entry:{kind:"gw.handoff"}, requestId:`job:${id}`})  -> watch
 *  (4) chat       Lead answers other messages immediately (job is background). User input during a Lead tool round joins that run (steer, R5).
 *  (5) progress   lane tool progress{note} -> appendEntry(lane, gw.progress). watch (sleep-poll, R3) sees it; at most once per progressCoalesceMs per job:
 *                 Lead.submit({type:"write", entry:{kind:"gw.report", data, model:[...]}, requestId:`rep:${id}:${entryId}`})  => the Lead MODEL sees it at the
 *                 next boundary, no run is started; egress also sends a user notice.
 *  (6) ask        ask{text, blocking:false} -> gw.ask; viewJob = awaiting_answer. ask{blocking:true} -> gw.ask{blocking} + best-effort terminate;
 *                 viewJob = blocked(needs_answer) because of the open blocking entry (R1), whether or not the run ended.
 *                 Push: Lead.submit({type:"input", whenBusy:"followUp", entry:{kind:"gw.report"}, requestId:`ask:${entryId}`}) => WAKES the Lead,
 *                 which answers from context or asks the user.
 *  (7) answer     Lead answer_question{text, ask?} -> resolveAsk -> lane.submit({input, entry:{kind:"gw.answer", data:{ask}}, whenBusy:"steer", requestId:`ans:${ask}`}).
 *  (8) revise     Lead revise_job{key, goal?, constraints?, done?} -> lane.submit({input, entry:{kind:"gw.revise"}, whenBusy:"steer", requestId:`rev:${callId}`}).
 *                 The job's effective brief = handoff data folded with every placed gw.revise (viewJob).
 *  (9) claim      lane tool claim_done{summary, outputs} -> gw.claim + terminate. watch: verify.ts checks every done signal of the effective brief
 *                 (deterministic, outside a commit) -> appendEntry(lane, gw.verify{results}).
 *                 pass: Lead.submit write gw.note{done} (visible, short, requestId `done:${id}`) THEN write gw.result (requestId `res:${id}`), both model-visible
 *                       (inform); then ONE commit [tombstone lane (R2), terminal completed]. Entry order = delivery order: tell first, then result.
 *                 fail: Lead.submit(input, followUp, entry gw.report{verify_failed, results}, requestId `ver:${claimEntry}`) => WAKES the Lead; it decides:
 *                       revise_job (fix instructions) or ask the user. No automatic retry. Job stays open (phase not_done).
 *  (10) /cancel   receive() sees the command: root.abort() (Lead's current run only; jobs untouched, R4) + Lead write gw.note{lead_cancelled, withdrawn:[ids]}
 *                 + template reply listing withdrawn inputs so the user can resend.
 *  (11) cancel a job  user says so in chat; Lead calls cancel_job{key} -> harness.abortTask(job). Bottom-up: subagents, lane runs, then the job's abort handler:
 *                 Lead.submit write gw.note{cancelled} (inform, requestId `cxl:${id}`), then ONE commit [tombstone lane (R2), terminal aborted].
 *                 Every later run-commit of the job is rejected by Durable (the abort handler's own commits are allowed).
 *  (12) kill -9   start(): install -> open -> ensureEgress -> resume. Each job resumes from its checkpoint (sleeping wakes; R3 keeps restarts at 0);
 *                 abort-marked jobs run only their handler; one recovered note per boot if any job is live.
 */

/* ====================================================================================================
 * 1. contract.ts : vocabulary + pure view (PUBLIC)
 * ==================================================================================================== */

export type JobId = TaskId;                  // Durable-minted
export type JobKey = string;                 // human key, unique among live jobs, e.g. "xai-papers-1102" (commands and the Lead use it)

/** Done signals: evidence: Dori lanes used file (156) and command stdout (9). File kinds are core; others come from SignalChecker plugins. */
export type DoneSignal =
  | { kind: "file"; path: string; check: "exists" | "nonempty" | { linesMatching: string; min: number } }
  | { kind: string; [k: string]: unknown };                  // plugin kinds, e.g. {kind:"command", argv, stdout}
export type Brief = { title: string; goal: string; constraints: readonly string[]; output: string; done: readonly DoneSignal[] };
export type Origin = { surface: string; thread?: string; inbound?: string; callId: string };   // where reports and results go back to

/** Lane transcript entries (kind -> data). Down entries are placed by Durable from input submissions; Up entries are written by lane tools. `at` = Harness clock. */
export type HandoffData  = { job: JobId; key: JobKey; brief: Brief; context: string; at: number };
export type ReviseData   = { job: JobId; patch: Partial<Brief>; note?: string; at: number };
export type AnswerData   = { job: JobId; ask: EntryId; text: string; at: number };
export type AskData      = { call: string; text: string; blocking: boolean; at: number };
export type ProgressData = { call: string; note: string; at: number };                 // free text; no percentage field
export type ClaimData    = { call: string; summary: string; outputs: readonly string[]; at: number };
export type VerifyData   = { claim: EntryId; results: readonly SignalResult[]; pass: boolean; at: number };   // written by the job task
export type SignalResult = { signal: DoneSignal; ok: boolean; observed: string };       // what was read, so the Lead can judge a fix
export type LaneStatusData = { state: "working" | "idle" | "lost" | "unknown"; at: number };                  // external lanes only

/** Lead entries written by the job task / gateway. `visible` notes are also delivered to the user by egress. */
export type NoteKind = "handoff" | "progress" | "ask" | "blocked" | "unblocked" | "verify_failed" | "done" | "failed" | "cancelled"
  | "silence" | "recovered" | "lead_cancelled";
export type NoteData = { job?: JobId; key?: JobKey; kind: NoteKind; text: string; visible: boolean; to?: Origin; at: number };

/** Derived, never stored. */
export type Phase = "running" | "awaiting_answer" | "blocked" | "verifying" | "not_done" | "cannot_verify" | "done" | "failed" | "cancelled";
export type Ask = { id: EntryId; text: string; blocking: boolean; status: "open" | "answered" | "moot" };
export type JobView = {
  job: JobId; key: JobKey; group?: string; origin: Origin;
  phase: Phase;
  why?: "needs_answer" | "parked" | "lane_idle_no_claim" | "lane_lost" | "lane_unknown";
  brief: Brief;                                    // effective brief: handoff folded with placed revisions
  asks: readonly Ask[];
  progress: readonly { note: string; at: number }[];   // last N, newest last
  activeSubagents: readonly { conversation: ConversationId; lastActivityAt?: number }[];
  lastVerify?: VerifyData;
  queued: readonly { kind: "gw.revise" | "gw.answer"; requestId?: string }[];   // from pi.inbox: received, not yet applied
  startedAt?: number; lastActivityAt?: number;
  result?: { text: string };
};
export type JobFacts = {
  record: TaskRecord<JsonObject, JsonObject, JsonObject>;     // status/outcome, abortRequested, startedAt/endedAt, input (key, brief, origin, group)
  lane: ConversationView;                                    // typed gw.* entries, docs["pi.live"], docs["pi.inbox"]
  parked: boolean;                                           // harness.inspect(): restart_limit in the job's scope
  laneBusy: "yes" | "no" | "unknown";                        // LaneDriver.busy
  subagents: JobView["activeSubagents"];
};
/** THE single owner of every state word. Rules:
 *   life      : outcome aborted or abortRequested -> cancelled (absorbing, wins over later entries) ; outcome failed -> failed ; outcome completed -> done ; else open
 *   asks      : each gw.ask (dedupe by call); answered iff a gw.answer{ask} entry exists after it; all open asks moot when life != open
 *   open phase: parked -> blocked(parked) ; laneBusy unknown -> cannot_verify(lane_unknown) ; open blocking ask -> blocked(needs_answer) (R1)
 *               ; latest gw.claim without a later gw.verify -> verifying ; latest gw.verify fail and no later lane activity -> not_done
 *               ; open non-blocking ask -> awaiting_answer ; !busy and no open ask and no claim -> blocked(lane_idle_no_claim) ; else running */
export function viewJob(f: JobFacts): JobView { throw new Error("not implemented"); }
export type Voice = (n: { kind: NoteKind; view: JobView }) => string;    // default templates; OPEN: model-voiced via plugin

/* ====================================================================================================
 * 2. job.ts : Durable task kinds (PRIVATE)
 * ==================================================================================================== */

type JobInput = { key: JobKey; brief: Brief; context: string; origin: Origin; group?: string };
type JobState =
  | { phase: "setup" }
  | { phase: "handoff"; lane: ConversationId }
  | { phase: "watch"; lane: ConversationId; cursor: EntryId | null; announced: Phase | null; lastProgressPushAt: number; lastActivityPushAt: number };

/** `gw.job` (ownership: conversation = Lead; background: true). The ONLY code that writes the Lead on behalf of a job.
 *   setup   : rt.commit: lane = scanConversations({ownerTaskId}) ?? createConversation({ownership:{kind:"task", taskId}}) ; configure(lane, laneAgent) -> handoff
 *   handoff : rt.conversation(lane).submit({input, entry gw.handoff, requestId `job:${id}`}) -> rt.commit(checkpoint watch)
 *   watch   : facts = readFacts (OUTSIDE a commit) ; v = viewJob(facts) ; news = typed lane entries after cursor
 *             - claim without verify: results = verify(brief.done) ; rt.commit(appendEntry(lane, gw.verify)) ; continue
 *             - verify pass: Lead writes note{done} then gw.result (submit, deterministic requestIds), then rt.commit [tombstone(lane), terminal completed]
 *             - push (see PushPolicy) via Lead.submit with deterministic requestId (dedupes across reruns), then rt.commit(cursor, announced, push times)
 *             - nothing new: rt.commit({status:"sleeping", until: now + pollMs, checkpoint})   (R3: never wait in memory)
 *             Every rt.commit rejects after the abort mark => a cancelled job cannot push, verify, or complete.
 *   abort   : runs after owned work is gone: Lead write note{cancelled} (submit, requestId), then rt.commit [tombstone(lane), terminal aborted]
 *  All Lead writes go through Lead.submit (write or input) with deterministic requestIds, never tx.appendEntry into the Lead mid-run:
 *  submit places model-visible entries at the next boundary, so a Lead tool round is never split (UNVERIFIED for appendEntry, avoided).
 *  Note: a Lead write via submit is not in the same commit as the cursor; the requestId makes the retry after a crash a no-op (exp3 showed 1 note after 6 kills). */
export declare const JobTask: unknown;

/** Push policy (user decision: push + pull; progress coalesced to the nudge interval).
 *   WAKE the Lead (input, followUp)    : ask, blocked, verify_failed, failed                      -> the Lead must act or decide
 *   INFORM the Lead (write with model) : progress (<= 1 per progressCoalesceMs per job), unblocked, silence (no lane activity for silenceAfterMs)
 *   Operator only (kind/data write)    : handoff, verify pass details, delivery events
 *   User notices: every visible note is delivered by egress to origin.thread. OPEN: whether `silence` wakes the Lead. */
export type PushKind = "wake" | "inform" | "operator";
export declare function pushKindOf(kind: NoteKind): PushKind;

/** `gw.egress` (one per surface; background in Lead). checkpoint {cursor}. Pump: Lead entries after cursor, OUTSIDE a commit (Conversation.entries, page cursor):
 *   deliver visible gw.note and gw.result to their `to` thread; deliver a Lead assistant answer when it is the `answer` EntryId of a settled gw.user submission
 *   (exact, no "final text" guess; graft r3c1), to that input's thread. Then rt.commit(cursor). At-least-once; key = EntryId. Sleep-poll like the job (R3). */
export declare const EgressTask: unknown;

/** Only reader of Durable for job facts (outside commits): harness.getTask, lane ConversationView, harness.inspect (parked), owned subagent conversations. */
export declare function readFacts(h: Harness, job: JobId, driver: LaneDriver, ctx: Context): Promise<JobFacts | undefined>;

/** Tombstone so a terminal job's lane never runs again (R2). Default: configure(lane, {model: null}).
 *  VERIFIED (exp6, SQLite): model:null => later inputs settle unanswered(no_model), also after reopen and for steers; Durable has no harness-wide default model.
 *  Lane creation must set the model explicitly (configure): a raw ownerless createConversation did not inherit the Lead's model (exp6). */
export declare function tombstone(tx: unknown, lane: ConversationId): Promise<void>;

/* ====================================================================================================
 * 3. verify.ts : deterministic checker (PRIVATE)
 * ==================================================================================================== */

/** The Lead model never judges a signal; this code reads the evidence. Core handles `file`; unknown kinds go to a SignalChecker plugin, else ok:false
 *  with observed "no checker for kind X" (fails closed). Runs in the job task, outside commits; its result is written as gw.verify. */
export declare function verify(signals: readonly DoneSignal[], checkers: ReadonlyMap<string, SignalChecker>, cwd: string): Promise<SignalResult[]>;

/* ====================================================================================================
 * 4. lane.ts : the boundary (PUBLIC). The lane transcript is the contract; the worker behind it is a Pi model or an external harness.
 * ==================================================================================================== */

export type LaneCaps = { readonly idempotentDelivery: boolean; readonly execution: "durable" | "external" };
export type Down = { kind: "gw.handoff"; data: HandoffData } | { kind: "gw.revise"; data: ReviseData } | { kind: "gw.answer"; data: AnswerData };
export interface LaneDriver {
  readonly name: string; readonly caps: LaneCaps;
  setup(tx: unknown, job: JobId, brief: Brief): Promise<ConversationId>;   // in the job's setup commit; external: also creates its adapter task owned by the job
  busy(view: ConversationView): "yes" | "no" | "unknown";                  // durable: docs["pi.live"].run !== undefined ; external: latest gw.lane.status
}
/** Default lane. Extension "gw.lane" selected as an explicit array (host defaults never leak in):
 *   ask{text, blocking}      appendEntry gw.ask ; blocking -> control.terminate (best effort only, R1) ; replay "safe"
 *   progress{note}           appendEntry gw.progress
 *   claim_done{summary, outputs} appendEntry gw.claim ; control.terminate
 *   hook onYield: neither claim nor open ask in this run -> continue once ("claim with claim_done, or ask")   (memo scope UNVERIFIED)
 *  VERIFIED (exp7): parallel lane tools appending kind/data-only entries mid-run keep tool results in call order and stay out of model context;
 *  transcript order is commit order, so viewJob keys by `call`, not by position.
 *  Lane tools write ONLY the lane transcript. Subagents (plugin tool) are owned by the lane's tool task (foreground) and created with
 *  extensions.remove [subagent, gw.lane]: they cannot recurse and cannot write gw.* entries; their output returns as the lane's tool result. */
export declare function durableLane(o: { model: ModelRef; extensions?: () => readonly Extension[] }): LaneDriver;
type ModelRef = { provider: string; modelId: string };
/** D5 (not built): an external harness lane = a LaneDriver + a Durable task owned by the job that polls the harness from its checkpoint cursor and appends
 *  gw.ask / gw.progress / gw.claim / gw.lane.status to the same lane transcript, and turns Down inputs into harness calls. Recovers: our coordination only.
 *  At-most-once harnesses write gw.lane.status{unknown} instead of replaying. Nothing above changes. */

/* ====================================================================================================
 * 5. lead.ts : the Lead (PRIVATE extension "gw.lead"; root conversation; explicit extension array: no work tools, no subagent)
 * ==================================================================================================== */
/** hand_off{title, goal, constraints[], output, done[], group?}  -> createTask(gw.job) ; key minted from title + date, unique among live jobs.
 *                                                                  Rejects only when policy.maxConcurrentJobs is reached (default Infinity).
 *  revise_job{key, patch, note?}   -> pre-check not terminal/marked ; lane.submit(gw.revise, steer, requestId `rev:${callId}`) ; post-check marked -> submission.abort()
 *  answer_question{text, ask?}     -> resolveAsk ; lane.submit(gw.answer, steer, requestId `ans:${ask}`) ; same pre/post-check
 *  cancel_job{key}                 -> harness.abortTask(job) ; returns "cancelling" (the user hears "cancelled" from the abort handler, when true)
 *  job_status{key?}                -> JobView(s) from readFacts + viewJob: THE source for any status claim (pull).
 *  section gw.rules: ask, never invent; no external actions; call job_status before claiming status; queued = received not applied;
 *                    on a cancel request call cancel_job or ask which job; a delegation needs done signals: propose them, confirm if unclear;
 *                    verify_failed: read the results, then revise_job with concrete fixes or ask the user. */
export type AskResolution = { ask: EntryId } | "ambiguous" | "none";
export declare function resolveAsk(open: readonly Ask[], hint: string | undefined): AskResolution;   // deferred seam: default = single open ask

/* ====================================================================================================
 * 6. plugin.ts : seams (PUBLIC)
 * ==================================================================================================== */

export interface Surface {
  readonly name: string;
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;   // at-least-once; out.id = EntryId
}
export type InboundMessage = { id: string; thread?: string; text: string; from?: string; at: number };
export type Outbound = { id: string; to?: string /* thread */; text: string; job?: JobKey };
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }

/** Commands bypass the Lead model. Core: `/cancel` (Lead only). Plugins add more (e.g. `/jobs`). Read-only PluginApi; no job writes. */
export type Command = { name: string; run(args: string, api: PluginApi, m: InboundMessage): Promise<string /* template reply */> };
export type SignalChecker = { kind: string; check(signal: DoneSignal, cwd: string): Promise<SignalResult> };
export interface PluginApi { jobs(): Promise<readonly JobView[]>; job(key: JobKey): Promise<JobView | undefined> }

export type Policy = {
  progressCoalesceMs: number;   // 15 min (Dori nudge)
  silenceAfterMs: number;       // 15 min
  pollMs: number;               // job/egress sleep-poll interval (R3); = progress latency floor. exp8: 50 jobs @200ms = <8% CPU; default proposal 1000
                                //   readFacts must read lane entries AFTER the cursor only (page cursor), not the whole context each poll
  maxConcurrentJobs: number;    // implemented, default Infinity
  contextTurns: number;         // OPEN: digest of last N Lead turns vs fork
  voice?: Voice;                // OPEN: template (default) vs model-voiced
};
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "storage.reopen" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; report?: ReportInfo["type"] }
  | { type: "note"; at: number; note: NoteData }          // observed from committed Lead notes (not a second source)
  | { type: "egress"; at: number; out: string; ok: boolean; ms: number };
export interface GatewayPlugin {
  readonly name: string;
  readonly lead?: readonly Extension[]; readonly lane?: readonly Extension[];
  readonly surface?: Surface; readonly commands?: readonly Command[]; readonly checkers?: readonly SignalChecker[];
  readonly policy?: Partial<Policy>; readonly onEvent?: (e: GatewayEvent) => void;
}
/** UNVERIFIED: chord's PluginRef is Facet | string | URL, so a plain object is not one. Either wrap with defineFacet (Chord host loads plugins) or drop
 *  the Chord loader and accept GatewayPlugin objects directly (Chord then only supplies Context and telemetry helpers). Decide in the plugin-boundary step. */
export declare function definePlugin(p: GatewayPlugin): PluginRef;

/* ====================================================================================================
 * 7. gateway.ts
 * ==================================================================================================== */

export type GatewayOptions = { storage: Storage; models: unknown; model: ModelRef; plugins: readonly PluginRef[]; lane?: LaneDriver; telemetry?: TelemetryContext; policy?: Partial<Policy>; now?: () => number };
export interface Gateway {
  /** Boot order (idempotent): 1 load plugins  2 registry.install(gw.lead, gw.lane, task kinds, plugin extensions)  3 Harness.open({registry, telemetry, onReport,
   *  settings, now}) ; Lead = root({agent:{extensions:[gw.lead,...], model}})  4 ensureEgress(surface)  5 resume()  6 recovered note once per boot if any job live
   *  7 surface.start. onReport task_parked -> Lead wake report {blocked, parked} keyed by taskId (retryTask stays an operator action). */
  start(): Promise<void>;
  /** Commands first (core `/cancel`: root.abort() + note + reply listing withdrawn inputs). Otherwise Lead.submit(input, whenBusy "steer", requestId `in:${surface}:${id}`,
   *  entry gw.user{surface, thread}). Span gw.inbound wraps the submit so Durable links its spans. */
  receive(m: InboundMessage): Promise<void>;
  stop(): Promise<void>;
  readonly inspect: { jobs(): Promise<readonly JobView[]>; history(key: JobKey): Promise<readonly NoteData[]>; graph(): Promise<unknown> };
}
export declare function createGateway(o: GatewayOptions): Gateway;

/* ---- growth (nothing built) ----
 * 2nd: delegation target/timing policy, context fork, retry limits, priorities, external harness lanes (D5), full reliability-table verification.
 * Bots (3rd): Down/Up data are plain JSON; a RemoteBotLane is an external-lane adapter whose harness is another bot's Surface; each bot keeps its own storage.
 */

declare const storage: Storage, models: unknown, model: ModelRef, sqliteTelemetryCtx: TelemetryContext, channel: string;
declare function discordSurface(o: object): PluginRef; declare function subagent(): PluginRef; declare function commandSignal(o: object): PluginRef;
declare function jobsCommand(): PluginRef; declare function consoleOpsLog(): PluginRef;
