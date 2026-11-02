/* ====================================================================================================
 * 1st architecture, ROUND-5 SYNTHESIS (base: candidate r5c1; grafts tagged [G-c2]/[G-c3]). Previous: alt/round4-final/. Not compiled. Deltas vs round 4 marked [R5];
 * proofs: ./proofs-r5/c1..c3 (rerun by the orchestrator and the cross-judge). Rationale: ./rationale.md.
 *
 * unmarked sections are the round-4 contract and still hold. Proofs: ./proofs/f1,f4,f5,f6,f7.ts (see rationale.md table).
 * ==================================================================================================== */

/* ====================================================================================================
 * 0. USAGE
 * ==================================================================================================== */
async function hostMain() {
  const gateway = createGateway({
    storage, models, workspace: "/srv/gw/work", telemetry,
    /** [R5] Roles = definitions mapped onto Durable's per-conversation agent (pi.agent: model, instructions, extensions, cwd). Core fixes the invariants (see RoleDef). */
    roles: {
      lead: { model, instructions: file("SOUL.md") },        // instructions: string | section provider. SOUL.md / memory = DEFERRED; this is the only seam
      lane: { model },                                         // a Lane always gets an explicit model (R2)
    },
    policy: { informEveryMs: 15 * 60_000, pollMs: 1_000, maxConcurrentJobs: Infinity },
    plugins: [
      discordBot({ token: env.DISCORD_BOT_TOKEN, guild: "...", channel: "...", owner: "<user id>" }),   // [R5] the 1st (and only) Surface
      subagent(), commandSignal({ allow: ["grep", "wc"] }), jobsCommand(), opsLog({ file: "ops.jsonl" }),
    ],
  });
  await gateway.start();
  process.on("SIGTERM", () => void gateway.stop());
}

/** [R5] discordBot = ONE plugin file around agent-messenger bot mode. Patterns reused from ~/.dori/discord-inbound.ts; nothing Discord leaks past Surface:
 *   inbound : DiscordBotListener message event -> drop unless author==owner && channel(or its thread) in scope -> ack reaction (deterministic, no model)
 *             -> sink.receive({ id: messageId, thread: threadId ?? channelId, text, at }).   id = Discord snowflake => the Lead requestId `in:discord:<id>` dedupes replays.
 *   backfill: on every (re)connect: fetch messages after the last seen snowflake (stored by the SURFACE in its own file; not gateway state) -> sink.receive each
 *             (dedupe by requestId makes overlap harmless) -> sink.status("reconnected").
 *   outbound: deliver(out) -> DiscordBotClient.sendMessage(thread, text, files?)  chunked at 2000 chars; out.id (EntryId or `${EntryId}@${thread}`) is the dedupe key (kept in the surface's own ledger file).
 *  2nd (iOS app, NOT built): needs (a) a Surface that can also PULL (jobs()/job(key) already exist on PluginApi) and (b) a push of job state changes: PluginApi.watch(): AsyncIterable<JobView>. Surface contract is otherwise sufficient. */

/* ====================================================================================================
 * 0.3 WALK (only changed steps)
 *  (8) claim -> seal [R5]   lane claim_done appends gw.claim. watch: claim is CURRENT iff no Down entry (handoff/revise/answer) is newer AND none queued AND lane idle
 *               -> phase verify: results = verify(brief.done) (outside commit) ; then ONE commit that
 *                  re-checks IN-TX `quiescent(lane, claim)` (pi.live.run absent, pi.inbox empty, no gw.* entry newer than the claim). Not quiescent -> discard (no write) -> watch.
 *                  fail -> append gw.verify{pass:false} -> watch (WAKE verify_failed).   pass -> append gw.verify{pass:true} + tombstone lane + checkpoint announce{result}  = THE SEAL.
 *               announce: ONE wake to the Lead (requestId done:<jobId>) carrying summary + outputs ; then commit terminal completed.   The Lead tells the user "done" first, then delivers.
 *  (9) /cancel  REMOVED [R5]. Nothing in the design calls root.abort of the Lead.
 *  (10) cancel a job [G-c2]: Lead tool cancel_job: if view is done/sealed -> refuse "already finished" ; else harness.abortTask(job), then WAIT for the job's terminal
 *               outcome and return "cancelled" or "too late: completed" (judge probe: no job<->Lead deadlock, the done wake is a queued followUp). Original:
 *               harness.abortTask(job) (bottom-up: subagents, lane run -- Durable WAITS for the lane's in-flight tool).
 *               abort handler: sealed? -> the job IS done: run the same closeOut as announce, outcome completed. else -> INFORM cancelled ; commit [tombstone ; terminal aborted].
 *  (7) revise [R5]: revise_job pre-checks view (terminal/sealed -> refuse). deliverDown returns the submission; a revise that settles `unanswered:no_model` (arrived after the seal) is reported to the Lead as REFUSED, never "accepted".
 * ==================================================================================================== */

/* ====================================================================================================
 * 1. vocab.ts  (unchanged except marked)
 * ==================================================================================================== */
export type JobId = TaskId; export type JobKey = string;
export type DoneSignal =
  | { kind: "file"; path: string; check: "exists" | "nonempty" | { linesMatching: string; min: number } }
  | ({ kind: string } & Record<string, unknown>);
export type NonEmpty<T> = readonly [T, ...T[]];
export type Brief = { title: string; goal: string; context: string; constraints: readonly string[]; output: string; done: NonEmpty<DoneSignal> };
export type Origin = { surface: string; thread?: string; inbound?: string };
/** [R5] ONE list of Down kinds; view, guard and facts all use it (single source of truth, no hand-synced copies). */
export const DOWN_KINDS = ["gw.handoff", "gw.revise", "gw.answer"] as const;
export type LaneEntry =
  | { kind: "gw.handoff"; data: { job: JobId; key: JobKey; brief: Brief; at: number } }
  | { kind: "gw.revise"; data: { patch: Partial<Brief>; note?: string; at: number } }
  | { kind: "gw.answer"; data: { ask: EntryId; text: string; at: number } }
  | { kind: "gw.ask"; data: { call: string; text: string; blocking: boolean; at: number } }
  | { kind: "gw.progress"; data: { call: string; note: string; at: number } }
  | { kind: "gw.claim"; data: { call: string; summary: string; outputs: readonly string[]; at: number } }
  | { kind: "gw.verify"; data: { claim: EntryId; results: readonly SignalResult[]; pass: boolean; at: number } }
  | { kind: "gw.lane.status"; data: { state: "working" | "idle" | "lost" | "unknown"; at: number } };
export type SignalResult = { signal: DoneSignal; ok: boolean; observed: string };
/** [R5] Lead-side entries (kind/data; the model-visible text is the submission content): gw.user {surface, thread} ; gw.wake {kind, job, key, origin, text, files?} (job -> Lead). */

/* ====================================================================================================
 * 2. view.ts  (pure; single owner of state words)
 * ==================================================================================================== */
export type JobState = "running" | "awaiting_answer" | "blocked" | "verifying" | "not_done" | "cannot_verify" | "done" | "failed" | "cancelled";
export type BlockedWhy = "needs_answer" | "parked" | "lane_idle_no_claim" | "lane_error";
export type Ask = { id: EntryId; text: string; blocking: boolean; status: "open" | "answered" | "moot" };
export type JobView = { job: JobId; key: JobKey; group?: string; origin: Origin; state: JobState; why?: BlockedWhy | "lane_lost" | "lane_unknown"; brief: Brief;
  asks: readonly Ask[]; progress: readonly { note: string; at: number }[]; subagents: readonly { conversation: ConversationId; lastActivityAt?: number }[];
  lastVerify?: Extract<LaneEntry, { kind: "gw.verify" }>["data"]; queued: readonly { kind: "gw.revise" | "gw.answer"; requestId?: string }[];
  startedAt?: number; lastActivityAt?: number; result?: { summary: string; outputs: readonly string[] } };
export type LaneFold = { cursor: EntryId | null; readonly _: unique symbol };
export declare function foldLane(prev: LaneFold | undefined, entries: readonly LaneEntry[]): LaneFold;
export type JobFacts = {
  job: { id: JobId; key: JobKey; group?: string; origin: Origin; startedAt?: number; outcome?: "completed" | "failed" | "aborted"; abortRequested: boolean; parked: boolean;
         sealed: boolean /* [R5] checkpoint.phase === "announce" */ };
  fold: LaneFold; live: "yes" | "no" | "unknown";
  queuedDown: boolean;                                   // [R5] pi.inbox holds a Down-kind item (revise/answer submitted, not yet placed)
  queued: JobView["queued"]; subagents: JobView["subagents"];
};
/** Rules, priority order [R5 changes marked]:
 *   aborted outcome -> cancelled ; completed outcome OR sealed -> done  [R5 F1: the seal beats abortRequested; only an UNSEALED abortRequested means cancelled]
 *   abortRequested -> cancelled ; failed ; parked -> blocked(parked) ; live unknown -> cannot_verify ; open BLOCKING ask -> blocked(needs_answer) (R1)
 *   | EPOCH [R5 F6/F7]: lastDown = newest of DOWN_KINDS ; a claim is CURRENT iff it is newer than lastDown AND !queuedDown.
 *       current claim, no later verify -> verifying ; current claim, failed verify -> not_done ;
 *       otherwise (stale/no claim): live or queuedDown -> running ; open non-blocking ask -> awaiting_answer ; lane error -> blocked(lane_error) ; else blocked(lane_idle_no_claim)
 *   i.e. "no claim SINCE the last Down", never "no claim anywhere". Keyed by `call`, never by transcript position (R6). */
export declare function viewJob(f: JobFacts): JobView;

/* ====================================================================================================
 * 3. report.ts  (single owner of Lead write policy)
 * ==================================================================================================== */
/** [R5] `result` kind DELETED (done carries the result: one write, no done->result window). `done` is now a WAKE; `cancelled` stays INFORM (the Lead asked for it; no user notice, the Lead already replied). */
export type ReportKind =
  | "handoff" | "state"
  | "ask" | "blocked" | "verify_failed" | "failed" | "done" | "recovered"      // WAKE: the Lead model runs and speaks (its answer IS the user message)
  | "progress" | "silence" | "cancelled";                                       // INFORM: model-visible; progress/silence also get a deterministic template NOTICE
export type Delivery = "operator" | "inform" | "wake";
export const REPORT_POLICY: Record<ReportKind, { delivery: Delivery; notice: boolean; gated?: "inform" }> = {
  handoff: { delivery: "operator", notice: false }, state: { delivery: "operator", notice: false },
  ask: { delivery: "wake", notice: false }, blocked: { delivery: "wake", notice: false }, verify_failed: { delivery: "wake", notice: false }, failed: { delivery: "wake", notice: false },
  done: { delivery: "wake", notice: false },          // [R5] result delivery = Lead-mediated. Fallback template if the wake settles `unanswered` (egress rule c)
  recovered: { delivery: "wake", notice: false },     // [R5] was inform+notice
  progress: { delivery: "inform", notice: true, gated: "inform" }, silence: { delivery: "inform", notice: true, gated: "inform" },
  cancelled: { delivery: "inform", notice: false },   // [R5] was notice:true
};
/** Realisation: operator = write{kind,data}; inform = write{kind,data,model}; wake = input{whenBusy:"followUp", entry:{kind:"gw.wake",data:{kind,job,key,origin,text,files?}}}. requestId = `${kind}:${causeId}` (done:<jobId>). */
export type Report = { kind: ReportKind; job?: JobView; text: string; key: string; files?: readonly string[] /* [R5] absolute paths under <workspace>/<key>/, from the SEALED result */ };
export type ReportMemo = { lastInformAt: number; lastState: JobState | null };
export declare function planReports(v: JobView, news: readonly LaneEntry[], now: number, memo: ReportMemo, informEveryMs: number): { reports: Report[]; memo: ReportMemo };
export interface LeadPort { report(r: Report, ctx: Context): Promise<void> }
export declare function leadPort(leadConversation: unknown): LeadPort;

/* ====================================================================================================
 * 4. facts.ts / verify.ts / lane.ts  (PRIVATE)
 * ==================================================================================================== */
export declare function readJob(h: unknown, job: JobId, resume: LaneFold | undefined, ctx: Context): Promise<{ facts: JobFacts; news: LaneEntry[] } | undefined>;
export type SignalEnv = { dir: string; readText(rel: string): Promise<string>; exists(rel: string): Promise<boolean>; signal: AbortSignal; exec(argv: readonly string[], opts?: { timeoutMs?: number }): Promise<{ code: number; stdout: string; stderr: string }> };
export declare function verify(signals: readonly DoneSignal[], checkers: ReadonlyMap<string, SignalChecker>, env: SignalEnv): Promise<SignalResult[]>;

/** [R5] THE guard that makes seal atomic against lane activity. Runs INSIDE the seal commit (Session serialises commits, so no submit/run can interleave).
 *  Reads before the commit's first table write: tx.doc(LiveDoc, lane).run === undefined ; tx.doc(InboxDoc, lane).items.length === 0 ; tx.scanEntries(lane, minEntryId: claim)
 *  has no gw.* entry besides the claim and gw.verify. Proven in proofs/f5.ts, f6.ts. */
export declare function quiescent(tx: Tx, lane: ConversationId, claim: EntryId): Promise<boolean>;
export declare function openLane(tx: unknown, job: { id: JobId; key: JobKey; brief: Brief }, plugins: readonly GatewayPlugin[], roles: Roles, workspace: string): Promise<ConversationId>;
export declare function deliverDown(lane: unknown, e: Extract<LaneEntry, { kind: (typeof DOWN_KINDS)[number] }>, requestId: string, ctx: Context): Promise<{ settled?: "unanswered"; reason?: string; id: SubmissionId }>;
/** [R5] tombstone is called ONLY inside the seal commit and the abort handler's terminal commit (never alone, never from a Lead write path). */
export declare function tombstone(tx: unknown, lane: ConversationId): Promise<void>;
export declare const LaneExtension: Extension;   // ask{text,blocking}, progress{note}, claim_done{summary,outputs}

/* ====================================================================================================
 * 5. job.ts  (task kind gw.job, background:true)
 * ==================================================================================================== */
export type JobStep =
  | { step: "setup" } | { step: "handoff"; lane: ConversationId }
  | { step: "watch"; lane: ConversationId; resume: { fold: LaneFold | undefined }; memo: ReportMemo }
  | { step: "verify"; lane: ConversationId; claim: EntryId; resume: { fold: LaneFold | undefined }; memo: ReportMemo }
  | { step: "announce"; lane: ConversationId; claim: EntryId; result: { summary: string; outputs: readonly string[] } };   // [R5] replaces `finish`; entering it = SEALED
/**
 *  setup/handoff   unchanged.
 *  watch           facts = readJob ; v = viewJob ; claim CURRENT (see view) && lane idle && no verify yet -> verify.   else planReports + short durable sleep (R3).
 *  verify          results = verify(brief.done) [outside commit]
 *                  commit(tx => !quiescent(tx,lane,claim) ? {->watch, NO writes}                                  // a revise/answer/run slipped in: the verdict is for a stale claim; drop it
 *                              : !pass ? appendEntry(gw.verify{pass:false}) -> watch
 *                              : appendEntry(gw.verify{pass:true}) ; tombstone(lane) ; -> announce{result})        // THE SEAL: one commit, abort-mark checked by Durable at commit
 *  announce        closeOut(): leadPort.report(done{result,files}) [idempotent requestId] ; commit terminal completed.
 *  abort handler   cp.step==="announce" ? closeOut() (outcome completed; a cancel that lost the race to the seal is a no-op)
 *                  : report(cancelled) ; commit[tombstone ; terminal aborted].   Durable has already aborted+awaited owned work (subagents, lane run) bottom-up.
 *  Linearisation point of "completed vs cancelled" = the seal commit. Nothing is announced before it. Everything after it is derived from the sealed checkpoint and idempotent.
 */
export declare const JobTask: unknown;

/* ====================================================================================================
 * 6. lead.ts  (root conversation; explicit extension array; NO work tools)
 * ==================================================================================================== */
/** Tools unchanged: hand_off, revise_job, answer_question, cancel_job, job_status. [R5] revise_job/cancel_job pre-check the view and map a late `unanswered:no_model` to "refused: finished".
 *  Section gw.rules adds [R5]: on a `done` wake: say "done" FIRST in one short sentence, then give the result (excerpt) and name the attached files; never claim anything not in the wake;
 *  a `verify_failed` wake: read results, revise_job or ask the user. user input content is prefixed "[#<thread>] " so one run can address two threads. */
export type AskResolution = { ask: EntryId } | "ambiguous" | "none";
export declare function resolveAsk(open: readonly Ask[], hint: string | undefined): AskResolution;

/** [R5] Role definitions. A role is data mapped onto Durable's per-conversation agent by createGateway; plugins cannot remove the core part. */
export type RoleDef = { model: { provider: string; modelId: string }; instructions?: string | (() => Promise<string>) /* rendered as the LAST section (README 378: unchanged sections stay cached) */; extensions?: readonly Extension[] };
export type Roles = { lead: RoleDef; lane: RoleDef };
/** Invariants fixed by core, enforced at start() (throws) : lead.extensions = [gw.lead, ...plugin lead ext(none in 1st)] and NEVER a work tool;
 *  lane.extensions = [gw.lane (always first), ...plugin lane ext]; lane model explicit; a plugin cannot configure(...) either role. */

/* ====================================================================================================
 * 7. plugin.ts + gateway.ts  (public)
 * ==================================================================================================== */
export type InboundMessage = { id: string; thread?: string; text: string; from?: string; at: number };
export type Outbound = { id: string; to?: string; text: string; job?: JobKey; files?: readonly string[] /* [R5] */ };
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }
export interface Surface { readonly name: string; start(sink: SurfaceSink, signal: AbortSignal): Promise<void>; deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown"> }
export interface PluginApi { jobs(): Promise<readonly JobView[]>; job(key: JobKey): Promise<JobView | undefined> }
export type Command = { name: string; run(args: string, api: PluginApi, m: InboundMessage): Promise<string> };   // [R5] no core commands any more ("/cancel" removed)
export type SignalChecker = { kind: string; check(signal: DoneSignal, env: SignalEnv): Promise<SignalResult> };
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; detail?: string }
  | { type: "msg"; at: number; dir: "in" | "out"; id: string; thread?: string; text: string; trace?: string };
export interface GatewayPlugin { readonly name: string; readonly surface?: Surface; readonly commands?: readonly Command[]; readonly checkers?: readonly SignalChecker[];
  readonly lane?: { readonly extensions?: readonly Extension[]; readonly external?: { readonly caps: { idempotentDelivery: boolean; execution: "durable" | "external" }; onOpen(tx: unknown, job: { id: JobId; lane: ConversationId }, report: LaneReport): Promise<void> } };
  readonly onEvent?: (e: GatewayEvent) => void }
export interface LaneReport { ask(call: string, text: string, blocking: boolean): Promise<void>; progress(call: string, note: string): Promise<void>; claim(call: string, summary: string, outputs: readonly string[]): Promise<void>; status(s: "working" | "idle" | "lost" | "unknown"): Promise<void> }
export type Policy = { informEveryMs: number; pollMs: number; maxConcurrentJobs: number; voice?: (r: Report) => string };
export type GatewayOptions = { storage: Storage; models: unknown; roles: Roles; workspace: string; telemetry?: TelemetryContext; plugins: readonly GatewayPlugin[]; policy?: Partial<Policy>; now?: () => number };
export interface Gateway { start(): Promise<void>; stop(): Promise<void>; readonly inspect: { jobs(): Promise<readonly JobView[]>; history(key: JobKey): Promise<readonly { at: number; state: JobState; why?: string }[]>; graph(): Promise<unknown> } }
export declare function createGateway(o: GatewayOptions): Gateway;

/** egress.ts [R5]: ONE task, three rules, all keyed by Durable records:
 *   (a) answer routing (F4): settled gw.user submissions grouped by `answer` EntryId; ONE Outbound per DISTINCT thread: {id:`${answer}@${thread}`, to: thread}. Steer-merged inputs each get the shared answer in their own thread.
 *   (b) wake answers: the answer to a gw.wake{done} submission -> origin.thread of the job, Outbound.files = sealed result files (raw result is attached by code, not retyped by the model).
 *   (c) notices: gw.report with notice:true (progress/silence template) -> origin.thread ; PLUS fallback: a gw.wake{done|recovered} submission settled `unanswered` -> template "작업 <key> 완료(검증됨). 결과: <files>" with the same id scheme.
 *  At-least-once; surface dedupes on out.id. Cursor in the egress task checkpoint. */
export declare const EgressTask: unknown;
export declare function routeAnswers(storage: unknown, lead: ConversationId): Promise<Outbound[]>;   // proofs/f4.ts is its prototype

/* growth: unchanged (verification protocol attaches at step verify + planReports; bots reuse LaneEntry as plain JSON). */
declare const storage: Storage, models: unknown, model: { provider: string; modelId: string }, telemetry: TelemetryContext, env: Record<string, string>;
declare function file(p: string): () => Promise<string>;
declare function discordBot(o: object): GatewayPlugin; declare function subagent(): GatewayPlugin; declare function commandSignal(o: object): GatewayPlugin; declare function jobsCommand(): GatewayPlugin; declare function opsLog(o: object): GatewayPlugin;

/* ---- [G-c2] view rule: a FRESH claim while the lane is still busy (a tool still running) reads as `running`, not `verifying`; the seal guard refuses anyway.
 * ---- [G-c3] optional policy flag `steerAcrossThreads` (default TRUE = R4 decision "steer"): when false, an input whose thread differs from every input of the
 *      live Lead run is submitted followUp instead of steer, so one Lead answer never covers two threads (removes the cross-thread leak accepted by c1/c2).
 * ---- [G-c3] TODO failure path: a job task code fault (onReport task_faulted/parked) ends as a `failed` wake with origin thread; not designed in detail.
 * ---- [G-c3] SIGKILL proof between seal and terminal: ./proofs-r5/c3/p1b.ts (announce derived from the sealed record, requestId-idempotent, count = 1).
 */

/* ==== [R5+ reply] egress REPLACED by a Lead tool (decision delegated by the user; see rationale.md section 7) ====
 * Lead tools: hand_off, revise_job, answer_question, cancel_job, job_status, reply.
 *   reply{text, files?, to: {input: InboundRef} | {job: JobKey}}  -> Surface.deliver to the thread resolved FROM RECORDS (never a model-typed thread id).
 *     replay "unsafe" (agent-messenger sendMessage has no nonce; interrupted -> model decides). files = sealed result paths for a done wake.
 *   GenerationTask.onYield guard: a run answering a gw.user input or a job wake that has no reply call -> continue ONCE (exp9 verified with faux);
 *     still none -> notify sends a template (done: "작업 <key> 완료(검증됨), 파일: ...").
 *   notify (small code, no model): progress/silence templates (<= 1 per 15 min per job) and fallbacks -> Surface.deliver.
 *   Removed: EgressTask, routeAnswers, Outbound id "<entryId>@<thread>", answer-entry tracking. F4 is handled by reply per thread.
 */
