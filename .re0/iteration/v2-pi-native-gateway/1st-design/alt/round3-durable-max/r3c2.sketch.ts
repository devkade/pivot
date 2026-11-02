/**
 * Gateway, 1st milestone, ROUND 3 (Durable-max), runner r3c2. Types + signatures only; bodies are `not implemented`. Nothing compiled or run.
 *
 * SHAPE IN ONE SENTENCE
 *   There is NO gateway-owned state: a job is one Durable task (`gw.job`, life = abort mark + outcome), its lane is a Durable conversation that task owns
 *   (its transcript of typed `gw.*` entries IS the message log; Durable's inbox/placement IS the receipt), the Lead is the root conversation, the job task is the
 *   single writer that mirrors lane facts into the Lead in commits that advance its own checkpoint, and "waiting for answer" vs "blocked" is ONE pure function
 *   (`viewJob`) over two Durable-owned values.
 *
 * MODULE MAP (core = 5 files + public seams; plugins are outside core)
 *   contract.ts  PUBLIC  entry vocabulary (defineEntry tokens), Down/Up payload types, JobView, `viewJob` (pure). The Lead<->Lane contract. No I/O.
 *   job.ts       PRIVATE the Durable task kinds `gw.job` (lane setup, mirror loop, completion, cancel) and `gw.egress` (one per surface). The only writer of
 *                Lead `gw.*` entries. Also `readFacts` (the only reader of Durable for job facts).
 *   lead.ts      PRIVATE Durable extension "gw.lead": tools hand_off / revise_work / answer_question / cancel_work / job_status + section "gw.rules".
 *   lane.ts      PUBLIC  `LaneDriver` (the D5 seam) + default `durableLane` + its extension "gw.lane" (tools ask / progress / finish, onYield nudge).
 *   gateway.ts   PUBLIC  createGateway / start / receive / stop / inspect; boot order; onReport routing.
 *   plugin.ts    PUBLIC  GatewayPlugin, Surface, Policy, definePlugin.
 *   plugins/*    OUT OF CORE: consoleOpsLog, sqliteTelemetry, subagent (lane tool), cliSurface / telegramSurface, externalHarnessLane (future).
 *
 * PACKAGES (pinned 1.4.0, experimental)
 *   pi-durable   everything stateful: Harness, conversations, tasks (job, egress), typed entries, inbox, abort tree, onReport, taskGraph, inspect.
 *   chord        `Context`/BACKGROUND_CONTEXT for every Durable call; plugin container hidden inside definePlugin (shape UNVERIFIED as in round 1).
 *   pi-telemetry TelemetryContext into HarnessOptions.telemetry (Durable emits pi.durable.* spans and STORES carriers on submissions/tasks);
 *                core adds exactly two spans (gw.inbound, gw.egress). sqlite exporter is a plugin.
 *   pi-ai        Models (required by Harness.open) and TypeBox `Type` for tool schemas.
 *
 * DURABLE FACTS used (VERIFIED in README + dist/*.d.ts unless marked UNVERIFIED)
 *   Tx.entry = read, tx.appendEntry = write; Conversation.entries + page cursor (minEntryId inclusive); doc roots JsonObject; never await runtime reads inside a commit;
 *   settle done|unanswered; SubmissionRecord.answer is an EntryId; abortTask only SCHEDULES the abort invocation (the MARK is committed); ToolControl.terminate ends a run settled done.
 *   NEW this round: input submissions accept `entry:{kind,data}` (placed as that entry; kind must not start `pi.`); `requestId` dedupes per conversation;
 *   ConversationView = {conversation, entries, docs} includes docs["pi.live"] (LiveState.run = a run is going) and docs["pi.inbox"] (queued items);
 *   `Conversation.watch` frames; TaskRecord has trace, abortRequested, startedAt/endedAt, state.outcome (also in `completing`); a run-invocation commit REJECTS once the abort
 *   mark exists; abort handler starts only after owned work (incl. owned conversations) is gone; ConversationOwnership {kind:"task"}; tx.scanConversations({ownerTaskId});
 *   tx.createTask(task,input,{ownership,conversationId,background}); `GenerationTask` hook `onYield` -> {continue}; HookApi.memo; HarnessOptions.onReport(info.type task_parked).
 *   UNVERIFIED: that pi.live.run stays defined across the whole run incl. tool rounds; that a submit into a conversation whose owner task is abort-marked is refused by the scheduler;
 *   HookApi.memo scope inside onYield; frame semantics of Conversation.watch under a reset; predicate for "final assistant text" in egress.
 */

import type { Static, TSchema } from "typebox";
import type { Context } from "@earendil-works/chord/context";
import type { PluginRef } from "@earendil-works/chord";
import type {
  Extension, Storage, ConversationId, EntryId, TaskId, TaskRecord, ConversationView, Entry, JsonObject, ReportInfo, Harness, ToolRegistration,
} from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/* ====================================================================================================
 * 0. USAGE (the spec; types below are derived from it)
 * ==================================================================================================== */

/** 0.1 Host. One storage, one process. Everything optional is a plugin or a policy. */
async function hostMain() {
  const gateway = createGateway({
    storage, models, model,                          // pi-ai Models + one ModelRef for Lead and Lane in 1st
    telemetry: sqliteTelemetryCtx,                   // default NOOP -> HarnessOptions.telemetry
    plugins: [
      consoleOpsLog(),                               // operator lines from GatewayEvent + onReport
      subagent(),                                    // gives the LANE agent a `subagent` tool; the Lead never gets it
      telegramSurface({ token }),                    // exactly one surface plugin
      policy({ silenceAfterMs: 20 * 60_000 }),       // OPEN D8 knobs live here: silence interval, voice (template|model), lane context (digest|fork)
    ],
    // lane: omitted => durableLane(). An external harness is `lane: externalHarnessLane(...)`; nothing else changes (section 3).
  });
  await gateway.start();                             // StartReport; announces "recovered" if a job was live
}

/** 0.2 Plugin author. One object. No Tx, no Harness, no way to write truth. */
export const exampleLaneTool = definePlugin({
  name: "example",
  lane: [/* Durable Extensions for the LANE agent (e.g. CodingTools) */],
  policy: { silenceAfterMs: 10 * 60_000 },
  onEvent: (e) => { /* GatewayEvent: facts only; a throw becomes op:error and never blocks core */ },
});

/** 0.3 End-to-end walk. Each step: who writes what, in which Durable object. */
async function walk(gw: Gateway) {
  // (1) chat. Surface -> gw.receive({id:"tg:101",...}) -> Lead.submit({input, requestId:"tg:101", entry:{kind:"gw.user"}}). Durable stores a trace carrier on the submission. No gateway write.
  // (2) hand off. Lead model calls hand_off{title, conditions}. ONE tool commit (api.commit): one-job check (scanTasks kind gw.job, non terminal) + tx.createTask(gw.job,
  //     {brief, contextDigest, origin:{callId, inbound}}, {ownership:{kind:"conversation"}, conversationId: lead, background:true}) + appendEntry(lead, gw.note{handoff_ack}).
  //     JobId = that TaskId. Rerun of the replay-safe tool finds the job whose input.origin.callId matches => same job.
  //     Job task phase `setup`: commit { createConversation(owner = this task) + configure(lane agent: explicit extensions, model) } -> checkpoint {lane}.  (rerun: scanConversations({ownerTaskId}))
  //     phase `handoff`: lane.submit({input, entry:{kind:"gw.handoff"}, requestId:`job:${task.id}`}) -> phase `watch`. Lead keeps chatting; background:true means Lead abort/idle never touch the job.
  // (3) lane asks, non-blocking: lane tool ask{text, blocking:false} -> appendEntry(lane, gw.ask{call, text}); the run continues. Job `watch` sees the frame, viewJob = awaiting_answer
  //     (open ask AND pi.live.run defined), commit { appendEntry(lead, gw.note{ask}) ; checkpoint.cursor = ask entry } in ONE commit. Exactly-once into the Lead by construction.
  // (4) lane asks, blocking: ask{blocking:true} returns control.terminate -> the lane run settles done. viewJob = blocked(needs_answer) (open ask AND no run). Job commits note{blocked}.
  // (5) user answers. Lead calls answer_question{text}: resolveAsk() -> lane.submit({input, entry:{kind:"gw.answer",data:{ask:<EntryId>}}, requestId:`ans:${ask}`, whenBusy:"steer"}).
  //     Durable places it (queued -> placed): the ask is "answered" when the gw.answer entry exists in the lane transcript; if the lane was idle a new run starts = unblocked.
  // (6) revise: revise_work -> lane.submit({input, entry:{kind:"gw.revise"}, requestId:`rev:${n}`, whenBusy:"steer"}). Until placed, pi.inbox shows it: JobView.queued, so the Lead never over-claims.
  // (7) cancel: cancel_work -> harness.abortTask(job). The abort MARK is one durable commit: from then on every run-commit of the job task REJECTS (no mirror, no result, no
  //     resurrection) and the scheduler never reruns its phases. Abort runs bottom-up: lane conversation work stops first; then the job's abort handler commits
  //     {appendEntry(lead, gw.note{cancelled}) ; terminal aborted} atomically => "cancelled" is announced exactly once and only when the lane is really stopped.
  // (8) kill -9 + restart. start(): registry.install(extensions) -> Harness.open -> ensureEgress(surface) -> harness.resume(). Job task reruns its phase from the checkpoint
  //     (setup/handoff are idempotent, watch re-subscribes from checkpoint.cursor); abort-marked tasks only run their abort handler => cancelled work is NOT restarted.
  //     Pending ask persists as a transcript entry. A note{recovered} is appended once per boot if a job is live.
  // (9) completion. Lane tool finish{text} -> appendEntry(lane, gw.result{call,text}) + terminate. Job watch: viewJob.result present -> ONE commit:
  //     appendEntry(lead, gw.note{done}) THEN appendEntry(lead, gw.result{job,text}) + return {status:"terminal", outcome:{completed}}. Entry order = delivery order = tell first, then result.
  //     A cancelled job cannot reach this commit (rejected by the abort mark).
  const v = await gw.inspect.job();            // truth: viewJob over live Durable values
  const t = await gw.inspect.history(v!.job);  // history: Lead gw.note stream for this job (each note records from -> to + at)
}

/* ====================================================================================================
 * 1. contract.ts : THE Lead<->Lane CONTRACT (public, pure). Same payloads a bot would use later (D4).
 * ==================================================================================================== */

export type JobId = TaskId;                       // Durable-minted. No gateway-minted ids anywhere: lane = ConversationId, ask = EntryId, answer requestId = `ans:${EntryId}`.

/** Typed entry kinds. Lane transcript carries all of them; Lead transcript carries only gw.user / gw.note / gw.result. `at` = Harness clock, stamped by the writer. */
export type Brief = { title: string; conditions: readonly string[] };
export type HandoffData = { job: JobId; brief: Brief; context: string; at: number };              // DOWN, placed by Durable as the lane's first input entry
export type ReviseData  = { job: JobId; rev: number; conditions: readonly string[]; note?: string; at: number };   // DOWN
export type AnswerData  = { job: JobId; ask: EntryId; text: string; at: number };                // DOWN
export type AskData     = { call: string; text: string; at: number };                            // UP, appended by lane tool; id = the entry's own EntryId
export type ProgressData= { call: string; note: string; at: number };                            // UP; free text, no percentage field on purpose
export type ResultData  = { call: string; text: string; at: number };                            // UP; a CLAIM (D3: verification would sit between this and the Lead)
export type FailedData  = { cause: string; origin: "lane" | "transport"; at: number };           // UP; written by the job task (ended_without_result) or an external adapter
export type LaneStatusData = { state: "working" | "idle" | "lost" | "unknown"; at: number };     // UP, ONLY from external lanes (Durable lane derives it from pi.live)

export declare const GwHandoff: Entry<HandoffData>, GwRevise: Entry<ReviseData>, GwAnswer: Entry<AnswerData>;
export declare const GwAsk: Entry<AskData>, GwProgress: Entry<ProgressData>, GwResult: Entry<ResultData>, GwFailed: Entry<FailedData>, GwLaneStatus: Entry<LaneStatusData>;
/** Lead side. `visible:false` notes exist for the operator history only (egress skips them). */
export type NoteData = { job: JobId; kind: NoteKind; from?: Phase; to?: Phase; text: string; visible: boolean; at: number };
export type NoteKind = "handoff_ack" | "ask" | "progress" | "blocked" | "unblocked" | "silence" | "done" | "failed" | "cancelled" | "recovered";
export declare const GwNote: Entry<NoteData>, GwLeadResult: Entry<{ job: JobId; text: string; at: number }>, GwUser: Entry<{ surface: string; from?: string }>;

/** Derived, never stored. THE single owner of "waiting for an answer" vs "blocked". */
export type Phase = "running" | "awaiting_answer" | "blocked" | "cannot_verify" | "done" | "failed" | "cancelled";
export type Ask = { id: EntryId; text: string; status: "open" | "answered" | "moot"; answeredAt?: number };
export interface JobView {
  job: JobId;
  life: "open" | "cancelling" | "done" | "failed" | "cancelled";   // from the job TaskRecord + presence of gw.result; "cancelling" = abort mark set, lane not yet stopped
  phase: Phase;
  why?: { reason: "needs_answer" | "parked" | "lane_idle_no_result" | "lane_lost" | "lane_unknown"; detail?: string };
  asks: readonly Ask[];
  queued: readonly { kind: "gw.revise" | "gw.answer"; requestId?: string }[];   // from pi.inbox: sent, not yet placed => Lead says "received, not applied yet"
  lastActivityAt?: number; lastNote?: string;
  result?: { text: string };
}

/** The Durable-owned inputs of the fold. Nothing here is gateway state. */
export type JobFacts = {
  job: TaskRecord<JsonObject, JsonObject, JsonObject>;       // life: state.status/outcome, abortRequested, startedAt/endedAt
  lane: ConversationView;                                   // typed gw.* entries, docs["pi.live"].run (busy), docs["pi.inbox"] (queued)
  parked?: boolean;                                         // harness.inspect(): a task in the job's scope is blocked by restart_limit
  laneBusy?: "yes" | "no" | "unknown";                      // set by LaneDriver.busy(); Durable lane = pi.live.run !== undefined
};
/** Pure, total, deterministic. Rules (the ONLY place that knows what the entries mean):
 *    life   : job outcome aborted -> cancelled; abortRequested && not terminal -> cancelling (treated as cancelled: absorbing, wins over everything later);
 *             outcome failed|faulted -> failed; gw.result present (and not abort-marked) -> done; else open.
 *    asks   : each gw.ask (dedup by `call`); answered iff a gw.answer{ask} entry exists AFTER it (Durable placed it); all open asks are moot when life != open.
 *    phase (life open): parked -> blocked(parked) ; laneBusy==="unknown" -> cannot_verify ; open ask && busy -> awaiting_answer (lane works on) ;
 *             open ask && !busy -> blocked(needs_answer) ; !busy && no ask && no result -> blocked(lane_idle_no_result) (job task fails it) ; else running.
 *    So `blocking` is NOT a stored flag: it is the lane run having ended, which Durable already knows. */
export function viewJob(f: JobFacts): JobView { throw new Error("not implemented"); }

/** Wording. Default = templates, no model call. Swappable via Policy.voice (OPEN D8). Pure. */
export type Voice = (n: { kind: NoteKind; view: JobView; ask?: Ask }) => string;

/* ====================================================================================================
 * 2. job.ts : the two Durable task kinds (PRIVATE) + readFacts
 * ==================================================================================================== */

type JobInput = { brief: Brief; context: string; origin: { callId: string; inbound?: string } };
type JobState =
  | { phase: "setup" }
  | { phase: "handoff"; lane: ConversationId }
  | { phase: "watch"; lane: ConversationId; cursor: EntryId | null; announced: Phase | null };   // cursor + announced = the ONLY mirror state, atomic with the Lead writes
type JobResult = { text: string } | null;

/** `gw.job` (defineTask; ownership: conversation(Lead), background:true; one live at a time in 1st).
 *    setup   : commit(tx) { lane = existing(scanConversations({ownerTaskId: task.id})) ?? createConversation({ownership:{kind:"task",taskId}}); configure(tx, lane, laneAgent) } -> {phase:"handoff", lane}
 *    handoff : lane handle = rt.conversation(lane); submit({input: brief+context, entry:{kind:"gw.handoff"}, requestId:`job:${task.id}`}) (dedupes on rerun) ; checkpoint -> watch
 *    watch   : (single long phase; a rerun re-enters it from the checkpoint)
 *        w = await laneConv.watch(ctx)                       // frames of the lane ConversationView; event-driven, no polling
 *        on every frame + on silence timer (rt.setTimer, recomputed from facts so a restart loses nothing):
 *          facts = {job: record, lane: frame.value, parked, laneBusy: driver.busy(frame.value)} ; v = viewJob(facts)
 *          news  = typed lane entries with id > cursor ; transitions = (announced -> v.phase)
 *          if v.result      -> rt.commit: [note done, GwLeadResult] + terminal completed         // tell first, then result, ONE commit
 *          else if v.phase==="blocked" && why==="lane_idle_no_result" -> rt.commit: [GwFailed in lane, note failed] + terminal failed
 *          else if news || transitions || silence -> rt.commit: append Lead notes (voice) ; return {status:"running", checkpoint:{...cursor', announced: v.phase}}
 *        EVERY rt.commit here REJECTS after the abort mark (Durable): a cancelled job can neither mirror, nor complete, nor double-notify.
 *    abort   : (runs only after owned work, the lane conversation, is gone) commit [note cancelled] + terminal aborted ; rerun after crash is safe (terminal once).
 *  Why not task status `waiting`: it needs `on:[TaskId]` and a task can only be finished by its own phase, never by a human answer from outside. Checked; insufficient. */
export declare const JobTask: unknown /* Task<JobInput, JobState, JobResult, {}> via defineTask */;

/** `gw.egress` (one per surface; background in Lead): checkpoint {cursor: EntryId}. Phase `pump`: read Lead entries after cursor (OUTSIDE a commit; Conversation.entries ascending,
 *  minEntryId inclusive => skip the cursor entry), for each deliverable entry (gw.note visible, gw.result, final assistant text [predicate UNVERIFIED]):
 *    d = await surface.deliver({id: String(entry.id), ...}) ; "delivered" | "unknown"(retry once after reconcile: a duplicate beats silence) ; then rt.commit(checkpoint.cursor = entry.id).
 *  At-least-once to the outside world: the cursor is advanced AFTER delivery. Durable cannot dedupe an external effect; the stable key is the EntryId. Crash-loop guard / parked / onReport come free. */
export declare const EgressTask: unknown;

/** The only reader of Durable for job facts. Reads OUTSIDE commits: record via harness.getTask, lane view via Conversation.viewState (or the watch frame), parked via harness.inspect(). */
export declare function readFacts(h: Harness, job: JobId, driver: LaneDriver, ctx: Context): Promise<JobFacts | undefined>;

/* ====================================================================================================
 * 3. lane.ts : THE BOUNDARY (public). Lane = a Durable conversation shaped journal; the worker behind it is a model OR an external harness.
 * ==================================================================================================== */

export interface LaneCaps {
  /** deliver() with the same Down id is safe to repeat. Durable lane: true (requestId). */
  readonly idempotentDelivery: boolean;
  /** durable: the worker's execution recovers with our storage. external: only the journal and the adapter's cursor recover; execution is the harness's business. */
  readonly execution: "durable" | "external";
}
export type Down = { kind: "handoff"; data: HandoffData } | { kind: "revise"; data: ReviseData } | { kind: "answer"; data: AnswerData };

export interface LaneDriver {
  readonly name: string; readonly caps: LaneCaps;
  /** In the job task's `setup` commit: create the lane conversation (owner = job task) and its agent. External: also create the adapter task `gw.lane.<name>` owned by the job (so cancel reaches it bottom-up). */
  setup(tx: unknown /* Tx */, job: JobId): Promise<ConversationId>;
  /** Down: idempotent by requestId. Durable lane: input submission with entry{kind}. External lane: WRITE submission (kind+data, never wakes a model, requestId dedupes) the adapter consumes. */
  deliver(lane: ConversationId, down: Down, h: LaneHandle, ctx: Context): Promise<{ requestId: string }>;
  /** Is the worker working? Durable lane: view.docs["pi.live"].run !== undefined. External: latest gw.lane.status entry, "unknown" if stale. */
  busy(view: ConversationView): "yes" | "no" | "unknown";
}
type LaneHandle = { submit(d: unknown, ctx: Context): Promise<{ abort(ctx: Context): Promise<string> }> };   // invocation-bound ConversationHandle

/** Default lane. Extension "gw.lane" (PRIVATE; selected EXPLICITLY as an array on the lane agent, so host defaults never leak in):
 *   ask{text, blocking}  : appendEntry(lane, GwAsk{call: api.callId}) ; blocking => control.terminate. replay:"safe" (dups collapse by `call` in viewJob). Returns the ask id (EntryId) to the model.
 *   progress{note}       : appendEntry(lane, GwProgress).
 *   finish{text}         : appendEntry(lane, GwResult) ; control.terminate.
 *   hook GenerationTask.onYield: if the transcript has neither gw.result nor an open ask, `continue` ONCE ("deliver with finish, or ask") ; once = HookApi.memo (UNVERIFIED scope).
 *  The lane's tools write ONLY the lane's own transcript. They never touch the Lead. No abort checks needed here: the Lead write path is the job task's guarded commit. */
export declare function durableLane(o: { model: ModelRefT; extensions?: () => readonly Extension[] }): LaneDriver;
type ModelRefT = { provider: string; modelId: string };

/** D5 external harness (NOT built). A plugin supplies `LaneDriver` + a Durable task `gw.lane.<name>` owned by the job task:
 *    phases: poll/subscribe the harness from its own checkpoint cursor ; in rt.commit append GwAsk / GwProgress / GwResult / GwLaneStatus to the SAME lane journal
 *    and advance the cursor atomically. Everything above (viewJob, mirror, cancel, completion) is unchanged: the journal is the contract, the worker is invisible.
 *  Recovers: Durable coordination (job task, journal, adapter cursor, cancel mark). Does NOT recover: the external execution; if the adapter cannot tell it appends
 *  GwLaneStatus{lost|unknown} and viewJob shows cannot_verify. At-most-once harnesses: the adapter writes a GwLaneStatus{unknown} entry instead of replaying a possibly-sent Down. */

/* ====================================================================================================
 * 4. lead.ts : the Lead (PRIVATE extension "gw.lead"; root conversation; selected explicitly so it has NO work tools and no subagent)
 * ==================================================================================================== */

/** Tools are thin and replay-safe; each does ONE Durable action. The Lead model never sees a task, conversation, or entry id except the ask id it must echo.
 *    hand_off{title, conditions}       api.commit: one-job check + createTask(gw.job) + note handoff_ack (section 0.3 step 2). {rejected:"job_open"} if one is live (lifting D2 = delete this check).
 *    revise_work{conditions, note?}    pre-check abort mark ; lane.submit(gw.revise, requestId `rev:${n}`, steer) ; post-check: if abort-marked now -> submission.abort()
 *    answer_question{text, ask?}       resolveAsk(view.asks, ask) ; same pre/post-check ; requestId `ans:${ask}`
 *    cancel_work{}                     harness.abortTask(job)  -> "cancelling"  (the user is told "cancelled" by the job's abort handler, when it is true)
 *    job_status{includeResult?}        returns JobView JSON from readFacts+viewJob. THE source for any claim about state. Section gw.rules: ask, never invent; no external actions;
 *                                      call job_status before claiming status; "queued" means received, not applied. (Section render can only read docs, so a pull tool, not a push section.) */
export type AskResolution = { ask: EntryId } | "ambiguous" | "none";
/** ANSWER-MATCHING SEAM (deferred by decision): default = the single open ask; else "ambiguous" => tool error so the Lead re-asks the user. A plugin may wrapTool(answer_question). */
export declare function resolveAsk(open: readonly Ask[], hint: string | undefined): AskResolution;

/* ====================================================================================================
 * 5. plugin.ts : seams (PUBLIC)
 * ==================================================================================================== */

export interface Surface {
  readonly name: string;                                                    // namespaces inbound ids; names the egress task
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;   // at-least-once; out.id = EntryId string = idempotency key
}
export interface InboundMessage { id: string; text: string; from?: string; at: number }
export interface Outbound { id: string; text: string; job?: JobId }
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }

export type Policy = { silenceAfterMs: number; voice: Voice; contextTurns: number /* OPEN: digest vs fork */ };
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "storage.reopen" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; cause?: string; report?: ReportInfo["type"] }
  | { type: "transition"; at: number; job: JobId; from?: Phase; to: Phase }       // observed from the committed gw.note stream (not a second source)
  | { type: "egress"; at: number; out: string; surface: string; ok: boolean; ms: number };
export interface GatewayPlugin {
  readonly name: string;
  readonly lead?: readonly Extension[]; readonly lane?: readonly Extension[];
  readonly surface?: Surface; readonly policy?: Partial<Policy>;
  readonly onEvent?: (e: GatewayEvent) => void;
}
export declare function definePlugin(p: GatewayPlugin): PluginRef;

/* ====================================================================================================
 * 6. gateway.ts
 * ==================================================================================================== */

export interface GatewayOptions {
  storage: Storage; models: unknown; model: ModelRefT; plugins: readonly PluginRef[];
  lane?: LaneDriver; telemetry?: TelemetryContext; now?: () => number;
}
export interface Gateway {
  /** Boot order IS the recovery story (idempotent):
   *   1 chord load plugins  2 registry.install(lead, lane, plugin extensions + task kinds)  [Durable stores only NAMES, code must be re-installed]
   *   3 Harness.open(storage,{registry, telemetry, onReport, now}) ; Lead = harness.root({agent:{extensions:[gw.lead], model}})
   *   4 ensureEgress(surface) (create `gw.egress` if none live)  5 harness.resume()  [job/egress/lane runs resume; abort-marked tasks only run their abort handler]
   *   6 if a job is live: Lead commit appendEntry(gw.note{recovered}) (once per boot)  7 surface.start.
   *  onReport(info): task_parked -> Lead note{blocked, parked} via a Lead commit keyed by taskId; session_failed -> supervise(): closed -> reopen with backoff, repeat 3-7. */
  start(): Promise<StartReport>;
  receive(m: InboundMessage): Promise<void>;       // span gw.inbound; lead.submit({input, requestId: m.id, entry:{kind:"gw.user"}})
  stop(): Promise<void>;
  readonly inspect: {
    job(id?: JobId): Promise<JobView | undefined>;                                              // truth: viewJob over Durable values
    history(id: JobId): Promise<readonly NoteData[]>;                                           // the job's gw.note stream (from -> to, at)
    graph(): Promise<unknown>;                                                                  // Durable harness.taskGraph / inspect(), as is
  };
}
export interface StartReport { reopened: boolean; jobs: { job: JobId; phase: Phase }[] }
export declare function createGateway(o: GatewayOptions): Gateway;

/* ====================================================================================================
 * 7. VERSUS BASELINE A (r2 synthesized: gw.ledger + Msg/Receipt + LanePort + gateway.relay)
 *    kept = same concept, same name/role | replaced = Durable feature does it | dropped = no longer exists | LOST = honest cost
 * ----------------------------------------------------------------------------------------------------
 *  A object / concept            -> r3c2                                                         lost / harder
 *  Msg log (gw.ledger.log)       -> REPLACED: lane transcript typed entries (Down = inputs with   no single readable log object; log is spread over
 *                                   entry{kind}, Up = tool-appended). Durable owns order/ids.      lane transcript + Lead notes + job record
 *  Receipt (sending/received/    -> REPLACED: Submission queued|placed|done/unanswered + pi.inbox LOST: sending/refused/uncertain states; the
 *   applied/refused/uncertain)      + requestId dedupe. "applied" = the gw.* entry is placed.    crash marker is gone (replay-safe tool + dedupe instead)
 *  foldJob(log, receipts)        -> KEPT as viewJob(JobFacts): pure, smaller, over Durable values  coupled to pi.live/pi.inbox doc shapes (experimental)
 *  ledger.ts + gw.ledger doc     -> DROPPED. No gateway doc. Single writers: lane tools -> lane   writes now span 3 writers (below), not 1 file
 *                                   transcript; job task -> Lead entries; Lead tools -> submit.
 *  Relay task per down message   -> DROPPED. Lead tool submits directly (requestId). One job task  Lead record and the submit are not one atomic commit;
 *   (gateway.relay)                 is the only gateway task besides egress.                       closed by replay-safe tool + pre/post abort check
 *  LanePort post/ack             -> REPLACED: lane writes typed entries to its own transcript;     no port object; external lanes append to the journal
 *                                   job task mirrors them. ack = Durable placement.
 *  Lane.deliver/observe/attach   -> KEPT narrower: LaneDriver{setup, deliver, busy}. attach is    observe's 3-layer Evidence collapsed into busy()+status
 *                                   DROPPED (a task rerun re-subscribes from its checkpoint).
 *  Notice entries + announce()   -> KEPT as typed Lead gw.note written by the job commit; the     announce() before/after diff now lives in the job watch loop
 *   (+ noticeKeys)                  diff uses checkpoint.announced; noticeKeys DROPPED (atomic cursor)
 *  Egress cursor + pump          -> REPLACED: `gw.egress` Durable task, checkpoint = cursor        none (gains parked/onReport/spans)
 *  reconcile / courier.sweep     -> DROPPED. Cancel = durable abort mark; no redeliver-cancel step.
 *  Cancel absorbing rule         -> REPLACED: abort mark + Durable rejects the job's run commits   late `result` is not stored as evidence, it never lands
 *  'uncertain' receipt           -> LOST in core. Only an at-most-once external adapter can write GwLaneStatus{unknown}; core cannot tell uncertain-delivery
 *  Party / from-to addressing    -> DROPPED now (add `from`,`to` to Down/Up data in D4)          bot-to-bot: no Msg envelope, see growth below
 *  Evidence {lane,coord,surface} -> REDUCED: laneBusy unknown|parked; surface health is a GatewayEvent only
 *  inspect.history (fold prefix) -> REPLACED: Lead gw.note stream (from->to,at); entries are stamped  transitions never announced (e.g. mark time of cancel
 *                                   with `at` by writers                                              before the handler) are only in telemetry
 *  minted JobId/MsgId, Cause     -> DROPPED: JobId=TaskId, ask=EntryId; correlation = Durable carriers (section f in rationale)
 *  Recovery order (10 steps)     -> SHORTENED (7 steps), no sweep
 *  Does Durable-max force the Lead to know Durable? The Lead MODEL never does. lead.ts (core code) does: it is a Durable root conversation. The D5 seam moved from
 *  "Lane port" to "journal + LaneDriver"; an external lane is a driver plus one Durable task, the Lead code is untouched.
 *
 *  GROWTH (nothing built): D3 verification = lane gw.result stays a claim; job watch stops auto-mirroring it (policy.verify), Lead gets accept_result / request_fix tools writing a
 *  Down `fix` input + criteria in HandoffData; viewJob gains phase "claimed". D4 bots = Down/Up are plain JSON `data`, so a RemoteBotLane is an external-lane adapter whose harness is
 *  the other bot's Surface; the receiving bot maps an inbound handoff to its own hand_off. Each bot keeps its own storage; no shared store.
 * ==================================================================================================== */

declare const storage: Storage, models: unknown, model: ModelRefT, sqliteTelemetryCtx: TelemetryContext;
declare function consoleOpsLog(): PluginRef; declare function subagent(): PluginRef; declare function telegramSurface(o: { token: string }): PluginRef;
declare function policy(p: Partial<Policy>): PluginRef; declare function externalHarnessLane(o: object): LaneDriver;
