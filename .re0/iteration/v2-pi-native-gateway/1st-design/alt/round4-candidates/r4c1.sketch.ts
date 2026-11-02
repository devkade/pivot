/**
 * Gateway 1st milestone, ROUND 4 restructure (r4c1). Types + signatures; bodies are `not implemented`. Nothing compiled.
 * Decisions fixed by the user (not reopened): structure B, pi-durable max, no gateway-owned state doc, one Lead, jobs = background tasks,
 * lane = job-owned conversation, subagent = lane tool-task conversation, done signals verified by a deterministic checker, push + pull.
 *
 * SHAPE IN ONE SENTENCE
 *   A functional core (viewJob + planStep: pure, table-testable) decides everything from Durable facts; a thin Durable shell (job task, egress task,
 *   Lead/Lane extensions) only reads facts, runs the planned action and commits; plugins contribute four things (surface, lane tools, signal checkers, event sinks).
 *
 * FILE LAYOUT  (package "gw"; two import entries: "gw" for hosts, "gw/plugin" for plugin authors; everything else is under src/internal and is not in `exports`)
 *   src/index.ts            HOST   : createGateway, types Gateway/GatewayOptions/Policy
 *   src/plugin.ts           AUTHOR : definePlugin, GatewayPlugin, Surface, SignalChecker, GatewayEvent, + protocol types (Brief, DoneSignal, SignalResult, JobView)
 *   src/internal/protocol.ts  entry vocabulary (kinds -> data), Brief, DoneSignal, NoteKind and THE write-policy table WRITES. No I/O.
 *   src/internal/view.ts      viewJob(facts): JobView.            PURE. single owner of every state word.
 *   src/internal/step.ts      planStep(view, news, state, policy, now): Step.   PURE. single owner of push/verify/complete decisions.
 *   src/internal/facts.ts     readFacts(harness, job): JobFacts.  the ONLY reader of Durable job records (outside commits, lane entries after a cursor).
 *   src/internal/job.ts       task kind gw.job (phases setup/handoff/watch + abort handler). Executes Steps. Only writer into the Lead for a job.
 *   src/internal/egress.ts    task kind gw.egress (per surface): Lead transcript -> surface.deliver; checkpoint = cursor.
 *   src/internal/lead.ts      extension gw.lead: tools hand_off, revise_job, answer_question, cancel_job, job_status + section gw.rules.
 *   src/internal/lane.ts      extension gw.lane: tools ask, progress, claim_done; lane creation + tombstone.
 *   src/internal/verify.ts    runChecks(signals, checkers, env): file signals built in; unknown kind fails closed.
 *   src/internal/gateway.ts   createGateway: plugin collection, boot order, receive(), /cancel, onReport routing.
 *   plugins/ (separate packages or dirs, import only "gw/plugin"): discord-surface, cli-surface, subagent, command-signal, ops-log, memory-surface (tests)
 *
 * DEPENDENCY DIRECTION (acyclic, left depends on nothing to its left)
 *   protocol <- view <- step                (pure; never import durable)
 *   protocol, view  <-  facts, verify, lane, lead   (durable-touching leaves)
 *   step, facts, verify, lane  <-  job ;  facts, protocol  <-  egress ;  job, egress, lead  <-  gateway  <-  index
 *   plugin.ts imports protocol/view TYPES only. Plugins never import durable internals except the public `Extension` type for lane tools.
 *
 * DURABLE/CHORD FACTS relied on (checked in /tmp/arch-1st/ground 1.4.0 README + d.ts unless marked UNVERIFIED)
 *   requestId dedupes per conversation; input entry:{kind,data}; write with `model` is placed at next boundary and starts no run; kind/data-only writes are invisible to the model;
 *   background task boundary; sleepUntil survives restart; restartLimit -> parked + onReport task_parked; scanConversations({ownerTaskId}); reset(handoff) and compact();
 *   ExecutionEnv.exec(argv) runs a program without a shell; no harness-wide default model; sections read documents only; Tx.entry is a READ; doc roots are JsonObject.
 *   Chord: PluginRef = Facet | string | URL (host.d.ts:55), Facet.setup(FacetApi{serve, root, registry, signal}) registers Chord contracts. chord/context: Context, traceIn, withTelemetry.
 *   UNVERIFIED: tool access to "latest gw.user entry of the Lead" (needed for Origin), submission.answer -> entry mapping for egress, hook onYield scope, compaction instructions in settings.
 */

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, ConversationView, EntryId, Extension, Storage, TaskId, TaskRecord, ReportInfo } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/* ====================================================================================================
 * 0. USAGE (the spec; types below are derived from it)
 * ==================================================================================================== */

/** 0.1 Host composition: one storage, one process, one surface, any number of other plugins. */
async function hostMain() {
  const gateway = createGateway({
    storage, models, model,
    telemetry,                                         // optional; ops/trace correlation via Durable carriers
    plugins: [
      discordSurface({ channel }),                     // exactly one plugin with `surface`; none = headless (tests drive gateway.receive)
      subagent(),                                      // lane tool `subagent`; the Lead never gets it
      commandSignal({ allow: ["grep", "test"] }),      // done-signal kind "command", runs via Durable ExecutionEnv.exec(argv)
      opsLog(),                                        // GatewayEvent -> console/file
    ],
    policy: { maxConcurrentJobs: Infinity },           // everything else defaulted (see Policy)
  });
  await gateway.start();                               // idempotent; recovers live jobs and says so
  // gateway.stop(); gateway.inspect.jobs(); gateway.inspect.history("xai-papers-1102")
}

/** 0.2 Plugin author A: a new SURFACE (the whole job: translate to InboundMessage, deliver Outbound). No Durable, no job state in sight. */
export const cliSurface = (): ReturnType<typeof definePlugin> => definePlugin({
  name: "cli",
  surface: {
    name: "cli",
    async start(sink, signal) { /* readline loop: sink.receive({id, thread:"main", text, at}) ; sink.status("up") */ throw new Error("not implemented"); },
    async deliver(out, signal) { /* print out.text ; return "delivered" | "unknown" (at-least-once; out.id is the dedupe key) */ throw new Error("not implemented"); },
  },
});

/** 0.3 Plugin author B: a new DONE-SIGNAL kind. Pure evidence reader; fails closed; the Lead model never judges it. */
export const sqlRowsSignal = (): ReturnType<typeof definePlugin> => definePlugin({
  name: "sql-rows",
  checkers: [{
    kind: "sql_rows",                                  // the Lead may now put {kind:"sql_rows", ...} in hand_off.done
    async check(signal, env, ctx) { /* observe; return {signal, ok, observed:"3 rows, min 5"} */ throw new Error("not implemented"); },
  }],
});

/** 0.4 End-to-end walk. Each step names the Durable object written. R# = experiment rule.
 *  (1) chat      Surface.receive -> gateway.receive(m): "/cancel" handled in core (see 12) else Lead.submit({input, whenBusy:"steer", requestId:`in:${surface}:${m.id}`,
 *                entry:{kind:"gw.user", data:{surface, thread}}}). Trace carrier stored by Durable on the submission.
 *  (2) hand_off  Lead tool hand_off{title, goal, background, constraints, output, done[], group?}. Rules (gw.rules): no done signal or unclear => ask the user first.
 *                Tool commit: createTask(gw.job,{key, brief, origin, group}, background) + kind/data-only Lead entry gw.note{handoff}. Many calls in one run = fan-out.
 *  (3) job       setup: lane = createConversation(owner=job task) + configure(lane agent: model explicit (R2), gw.lane + plugin lane tools, explicit array)
 *                handoff: lane.submit({input: brief.goal+background, entry gw.handoff, requestId:`job:${id}`}); then watch.
 *  (4) chat      Lead answers other messages at once (jobs are background). Steer during a Lead tool round joins that run (R5).
 *  (5) progress  lane tool progress{note} -> gw.progress. watch step sees it; at most 1 inform per progressCoalesceMs per job (WRITES.progress).
 *  (6) ask       ask{text, blocking:false} -> awaiting_answer, work continues. ask{blocking:true} -> best-effort terminate; blocked(needs_answer) is DERIVED from the open entry (R1).
 *                Wake: Lead.submit(input, followUp, gw.report{ask}). Lead answers from context or asks the user.
 *  (7) answer    Lead answer_question{text, ask?} -> lane.submit(gw.answer, steer, requestId `ans:${ask}`). Matching = resolveAsk (deferred seam).
 *  (8) revise    Lead revise_job{key, patch} -> lane.submit(gw.revise, steer, `rev:${callId}`). Effective brief = handoff folded with placed gw.revise.
 *  (9) claim     lane claim_done{summary, outputs} -> gw.claim (+terminate). Next watch step: runChecks(effective brief.done) OUTSIDE a commit -> commit gw.verify.
 *                pass: inform{done} then inform{result} (deterministic requestIds, in that order), then ONE commit [tombstone lane (R2), terminal completed].
 *                fail: wake{verify_failed, results}. Job stays open (not_done). Lead model: revise_job with fixes, or ask the user. No automatic retry.
 *  (10) status   Lead job_status{key?} -> readFacts + viewJob. The only source for status claims (pull).
 *  (11) cancel job  Lead cancel_job{key} -> harness.abortTask(job). Bottom-up (subagents, lane runs) then job abort handler: inform{cancelled}, ONE commit [tombstone, terminal aborted].
 *  (12) /cancel  core, no model: root.abort() (Lead's current run only; jobs keep running, R4) ; reply lists withdrawn queued inputs so the user can resend.
 *  (13) kill -9  start(): open -> ensureEgress -> resume. Jobs resume from checkpoint; watching = short sleeps so restarts stay 0 (R3); abort-marked jobs run only their handler;
 *                one `recovered` operator note per boot if any job is live; user is told once.
 */

/* ====================================================================================================
 * 1. internal/protocol.ts : vocabulary and the write-policy table (types public via "gw/plugin")
 * ==================================================================================================== */

export type JobId = TaskId;
export type JobKey = string;                           // human key unique among live jobs; minted from title+date by hand_off
export type Origin = { surface: string; thread?: string };

export type DoneSignal =
  | { kind: "file"; path: string; check: "exists" | "nonempty" | { linesMatching: string; min: number } }
  | { kind: string; [k: string]: unknown };
/** `background` is written by the Lead MODEL (O3): the lane gets a self-contained brief, never the Lead transcript. Same shape a bot handoff / external harness needs. */
export type Brief = { title: string; goal: string; background: string; constraints: readonly string[]; output: string; done: readonly DoneSignal[] };
export type SignalResult = { signal: DoneSignal; ok: boolean; observed: string };

/** Lane transcript entries. Down = placed by Durable from our input submissions. Up = appended by lane tools / the job task. All `at` = harness clock. */
export type EntryMap = {
  "gw.handoff":  { job: JobId; key: JobKey; brief: Brief; at: number };                 // down
  "gw.revise":   { job: JobId; patch: Partial<Brief>; note?: string; at: number };      // down
  "gw.answer":   { job: JobId; ask: EntryId; text: string; at: number };                // down
  "gw.ask":      { call: string; text: string; blocking: boolean; at: number };         // up
  "gw.progress": { call: string; note: string; at: number };                            // up; no percentage field exists
  "gw.claim":    { call: string; summary: string; outputs: readonly string[]; at: number }; // up; a CLAIM, not a fact
  "gw.verify":   { claim: EntryId; results: readonly SignalResult[]; pass: boolean; at: number }; // up, written by the job task only
};

/** Lead-side notes. ONE table owns "how does each kind reach the Lead and the user". Nothing else decides this. */
export type NoteKind =
  | "handoff" | "progress" | "ask" | "blocked" | "unblocked" | "verify_failed" | "done" | "result"
  | "failed" | "cancelled" | "silence" | "recovered" | "lead_cancelled";
export type WritePolicy = {
  /** wake = Lead.submit input followUp (Lead must act); inform = Lead.submit write with model (seen next boundary, no run); operator = kind/data-only (invisible to the model) */
  mode: "wake" | "inform" | "operator";
  /** inform rows are delivered to the user as a template notice by egress. wake rows are told to the user by the Lead's own answer (no duplicate notice). */
  notifyUser: boolean;
  /** at most one per job per window; undefined = every occurrence. requestId is always `${kind}:${job}:${discriminator}` so reruns dedupe. */
  coalesceMs?: "progressCoalesceMs" | "silenceAfterMs";
};
export const WRITES: Readonly<Record<NoteKind, WritePolicy>> = {
  handoff:       { mode: "operator", notifyUser: false },
  progress:      { mode: "inform",   notifyUser: true,  coalesceMs: "progressCoalesceMs" },
  ask:           { mode: "wake",     notifyUser: false },
  blocked:       { mode: "wake",     notifyUser: false },
  unblocked:     { mode: "inform",   notifyUser: false },
  verify_failed: { mode: "wake",     notifyUser: false },
  done:          { mode: "inform",   notifyUser: true  },   // short "tell first" line, written BEFORE result
  result:        { mode: "inform",   notifyUser: true  },
  failed:        { mode: "wake",     notifyUser: false },
  cancelled:     { mode: "inform",   notifyUser: true  },
  silence:       { mode: "inform",   notifyUser: false, coalesceMs: "silenceAfterMs" },  // OPEN: wake?
  recovered:     { mode: "operator", notifyUser: true  },
  lead_cancelled:{ mode: "operator", notifyUser: false },
};
export type NoteData = { job?: JobId; key?: JobKey; kind: NoteKind; text: string; to?: Origin; at: number };

/* ====================================================================================================
 * 2. internal/view.ts : PURE. Job state is a view over Durable records; there is no stored status.
 * ==================================================================================================== */

export type Phase = "running" | "awaiting_answer" | "blocked" | "verifying" | "not_done" | "cannot_verify" | "done" | "failed" | "cancelled";
export type Ask = { id: EntryId; text: string; blocking: boolean; status: "open" | "answered" | "moot" };
export type JobView = {
  job: JobId; key: JobKey; group?: string; origin: Origin;
  phase: Phase; why?: "needs_answer" | "parked" | "lane_idle_no_claim" | "lane_unknown";
  brief: Brief;                                        // effective: handoff folded with placed revisions
  asks: readonly Ask[]; progress: readonly { note: string; at: number }[];
  activeSubagents: readonly { conversation: ConversationId; lastActivityAt?: number }[];
  lastVerify?: EntryMap["gw.verify"];
  queued: readonly { kind: "gw.revise" | "gw.answer"; requestId?: string }[];  // from pi.inbox: received, not yet applied
  startedAt?: number; lastActivityAt?: number; result?: { text: string };
};
/** Plain data; facts.ts fills it. view/step never see Durable objects, so tests build it by hand. */
export type JobFacts = {
  record: Pick<TaskRecord, "id" | "status" | "outcome" | "abortRequested" | "startedAt" | "endedAt"> & { input: { key: JobKey; brief: Brief; origin: Origin; group?: string } };
  entries: readonly { id: EntryId; kind: string; data: unknown }[];     // typed gw.* lane entries only (cursor-bounded in the shell; full for pull)
  queued: JobView["queued"]; parked: boolean; laneBusy: "yes" | "no" | "unknown";
  subagents: JobView["activeSubagents"];
};
/** Rules, first match wins:
 *  life      aborted | abortRequested -> cancelled (absorbing) ; failed -> failed ; completed -> done
 *  open      parked -> blocked(parked) ; laneBusy unknown -> cannot_verify(lane_unknown) ; open blocking ask -> blocked(needs_answer) (R1: from the ENTRY, not run end)
 *            ; latest claim without later verify -> verifying ; latest verify fail and no later lane activity -> not_done ; open non-blocking ask -> awaiting_answer
 *            ; !busy && no open ask && no claim -> blocked(lane_idle_no_claim) ; else running
 *  asks      keyed by `call`; answered iff a gw.answer{ask} exists after it; all moot when life != open. Transcript order = commit order (R6): never infer from position alone. */
export function viewJob(f: JobFacts): JobView { throw new Error("not implemented"); }

/* ====================================================================================================
 * 3. internal/step.ts : PURE. What should the job task do next? Single owner of push / verify / complete decisions.
 * ==================================================================================================== */

export type Watch = { cursor: EntryId | null; announced: Phase | null; lastPushAt: Partial<Record<NoteKind, number>> };   // the whole checkpoint
export type Policy = {
  progressCoalesceMs: number;   // 15 min (decision)
  silenceAfterMs: number;       // 15 min
  pollMs: number;               // watch sleep; R3 (never wait in memory); R7: 50 jobs @200ms < 8% CPU -> default 1000
  maxConcurrentJobs: number;    // default Infinity
  voice: (n: { kind: NoteKind; view: JobView }) => string;   // template default. OPEN: model-voiced via a plugin policy
};
export type Step =
  | { do: "verify"; claim: EntryId }                                            // run checks, commit gw.verify, replan
  | { do: "push"; notes: readonly { kind: NoteKind; requestId: string; text: string }[]; next: Watch }
  | { do: "complete"; notes: readonly { kind: NoteKind; requestId: string; text: string }[] }   // notes (done then result) THEN one terminal commit
  | { do: "sleep"; until: number; next: Watch };
export function planStep(view: JobView, w: Watch, p: Policy, now: number): Step { throw new Error("not implemented"); }

/* ====================================================================================================
 * 4. internal/job.ts : Durable shell for one job. Thin: read facts, plan, execute, commit.
 * ==================================================================================================== */

/** gw.job  (owner = Lead conversation, background: true). Checkpoint = {phase, lane, watch}. Input = {key, brief, origin, group}.
 *  setup   rt.commit: lane = scanConversations({ownerTaskId}) ?? createConversation({ownership:{kind:"task",taskId}}) ; configure(lane, laneAgent(model, tools)) -> handoff
 *  handoff lane.submit(gw.handoff, requestId `job:${id}`) ; commit checkpoint -> watch
 *  watch   loop { facts = readFacts(job, since w.cursor)  [outside commit]; view = viewJob(facts); step = planStep(view, w, policy, now());
 *            verify   -> results = runChecks(view.brief.done, checkers, env) ; rt.commit(appendEntry(lane, gw.verify))
 *            push     -> for each note: Lead.submit(WRITES[kind].mode, requestId)   [idempotent] ; rt.commit(next)
 *            complete -> notes (done, result) ; rt.commit([tombstone(lane), terminal completed])
 *            sleep    -> rt.commit({status:"sleeping", until, checkpoint: next})   (R3) }
 *  abort   (handler, after owned work is gone) inform{cancelled} ; rt.commit([tombstone(lane), terminal aborted])  — Durable rejects run commits after the abort mark.
 *  failure onReport(task_faulted|task_parked) -> gateway wakes the Lead with {failed|blocked(parked)} keyed by taskId. retryTask stays an operator action. */
export declare const JobTask: unknown;

/** Only reader of Durable job records. Lane entries AFTER the cursor for the watch loop (R7), full read only for job_status/inspect. */
export declare function readFacts(job: JobId, o: { after?: EntryId | null }): Promise<JobFacts | undefined>;

/** R2: terminal commits make the lane inert: configure(lane,{model:null}) -> later submits settle unanswered(no_model), survives reopen (exp6). Lane creation sets the model explicitly. */
export declare function tombstone(tx: unknown, lane: ConversationId): void;

/* ====================================================================================================
 * 5. internal/egress.ts : Lead transcript -> surface. One rule, one table.
 * ==================================================================================================== */

/** gw.egress per surface; checkpoint {cursor}. Pump outside commits (Conversation.entries + page cursor). Delivers, keyed by EntryId (at-least-once):
 *   (a) gw.note entries whose WRITES[kind].notifyUser, to note.to ;
 *   (b) the assistant answer of every settled input submission whose entry carries `to` (gw.user, and wake gw.report) — exact via submission.answer (UNVERIFIED mapping);
 *   then rt.commit(cursor). Sleep-polls like the job. Emits GatewayEvent egress{ok, ms}. */
export declare const EgressTask: unknown;

/* ====================================================================================================
 * 6. internal/verify.ts : the checker (O4)
 * ==================================================================================================== */

/** Evidence readers run in the JOB task process, outside any commit, never from model-written code. Core: `file` (via the lane's ExecutionEnv: same cwd the lane worked in).
 *  A plugin SignalChecker gets `env` (Durable ExecutionEnv: read/exec(argv), no shell) and a Context carrying a timeout. Unknown kind => ok:false "no checker for kind X" (fails closed). */
export interface CheckEnv { readFile(path: string, ctx: Context): Promise<Uint8Array>; exec(argv: readonly string[], ctx: Context): Promise<{ code: number; stdout: string; stderr: string }> }
export declare function runChecks(signals: readonly DoneSignal[], checkers: ReadonlyMap<string, SignalChecker>, env: CheckEnv, ctx: Context): Promise<SignalResult[]>;

/* ====================================================================================================
 * 7. internal/lane.ts and internal/lead.ts : the two Durable extensions
 * ==================================================================================================== */

/** gw.lane, selected as an EXPLICIT array with plugin lane tools (host defaults never leak in). All tools write ONLY the lane transcript (kind/data-only appendEntry; safe mid-run, R6).
 *   ask{text, blocking}  -> gw.ask ; blocking => control.terminate (best effort: R1 says the entry, not the termination, defines blocked)
 *   progress{note}       -> gw.progress
 *   claim_done{summary, outputs} -> gw.claim ; control.terminate
 *  Subagent plugin tool: child conversation owned by the lane's tool task (foreground), created with extensions.remove [subagent, gw.lane]: cannot recurse or write gw.* . */
export declare const LaneExtension: Extension;

/** gw.lead on the root conversation; explicit array: no work tools, no subagent.
 *   hand_off{title, goal, background, constraints[], output, done[], group?}  rejects only at policy.maxConcurrentJobs ; key unique among live jobs ; origin from the triggering gw.user entry (UNVERIFIED)
 *   revise_job{key, patch, note?}   pre-check not terminal/marked ; lane.submit(gw.revise, steer) ; post-check marked -> submission.abort()
 *   answer_question{text, ask?}     ask resolved by resolveAsk ; same pre/post checks
 *   cancel_job{key}                 abortTask(job) ; returns "cancelling"
 *   job_status{key?}                JobView(s) via readFacts+viewJob
 *  section gw.rules: ask, never invent; no external actions; job_status before any status claim; "queued" = received not applied; a delegation needs done signals (propose; confirm if unclear);
 *  hand_off.background must be self-contained; verify_failed -> read results, then revise_job with concrete fixes or ask the user. */
export declare const LeadExtension: Extension;
export type AskResolution = { ask: EntryId } | "ambiguous" | "none";
export declare function resolveAsk(open: readonly Ask[], hint?: string): AskResolution;   // deferred seam: default = the single open ask

/* ====================================================================================================
 * 8. plugin.ts : the ONLY surface a plugin author sees (O1)
 * ==================================================================================================== */

export type InboundMessage = { id: string; thread?: string; text: string; from?: string; at: number };
export type Outbound = { id: string; to?: string; text: string; job?: JobKey };
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }
export interface Surface {
  readonly name: string;
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;
}
export type SignalChecker = { readonly kind: string; check(signal: DoneSignal, env: CheckEnv, ctx: Context): Promise<SignalResult> };
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; report?: ReportInfo["type"] }
  | { type: "note"; at: number; note: NoteData }                       // observed from committed Lead notes, not a second source
  | { type: "egress"; at: number; out: string; ok: boolean; ms: number };
/** Four capabilities, all optional, no others. A plugin cannot write job state, the Lead, or a Tx. */
export interface GatewayPlugin {
  readonly name: string;
  readonly surface?: Surface;
  readonly lane?: readonly Extension[];                  // extra LANE tools (e.g. subagent)
  readonly checkers?: readonly SignalChecker[];
  readonly onEvent?: (e: GatewayEvent) => void;
}
/** O1 proposal: plain objects. `definePlugin` is identity + duplicate-name/capability validation at creation. See rationale for the chord facet bridge. */
export declare function definePlugin(p: GatewayPlugin): GatewayPlugin;

/* ====================================================================================================
 * 9. gateway.ts / index.ts : HOST API
 * ==================================================================================================== */

export type ModelRef = { provider: string; modelId: string };
export type GatewayOptions = { storage: Storage; models: unknown; model: ModelRef; plugins: readonly GatewayPlugin[]; telemetry?: TelemetryContext; policy?: Partial<Policy>; now?: () => number };
export interface Gateway {
  /** Boot (idempotent): validate plugins (<=1 surface, unique checker kinds) -> registry.install(gw.lead, gw.lane, task kinds, plugin lane extensions) ->
   *  Harness.open({registry, telemetry, onReport, settings:{restartLimit default, compaction enabled}, now}) -> Lead = root({agent:{model, extensions:[gw.lead]}}) ->
   *  ensureEgress -> resume -> `recovered` if any job live -> surface.start. */
  start(): Promise<void>;
  /** "/cancel" first (core). Otherwise Lead.submit(input, steer, requestId `in:${surface}:${id}`, entry gw.user{surface,thread}) inside span gw.inbound. */
  receive(m: InboundMessage): Promise<{ withdrawn?: readonly string[] }>;
  stop(): Promise<void>;
  readonly inspect: { jobs(): Promise<readonly JobView[]>; history(key: JobKey): Promise<readonly NoteData[]> };   // operator only; truth stays in Durable
}
export declare function createGateway(o: GatewayOptions): Gateway;

/* ---- growth, nothing built ----
 * 2nd verification protocol: attaches in planStep (a new Step "dispatch criteria") + hand_off.done; lane "done" is already only a claim.
 * Bots (3rd): EntryMap + Brief are plain JSON; a RemoteBotLane is a lane whose transcript entries come from another bot's surface; each bot owns its own storage.
 * External harness lane (D5): a plugin `lane` extension + a Durable task owned by the job that polls the harness and appends gw.ask/gw.progress/gw.claim to the SAME lane transcript;
 *   it must also expose `busy` (needs a LaneDriver seam added to GatewayPlugin then; absent now). Recovers coordination only, not harness execution.
 */

declare const storage: Storage, models: unknown, model: ModelRef, telemetry: TelemetryContext, channel: string;
declare function discordSurface(o: object): GatewayPlugin; declare function subagent(): GatewayPlugin; declare function commandSignal(o: object): GatewayPlugin; declare function opsLog(): GatewayPlugin;
