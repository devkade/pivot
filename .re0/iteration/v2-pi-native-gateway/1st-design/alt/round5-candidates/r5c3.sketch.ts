/**
 * Gateway 1st milestone: ROUND 5 REVISED SKETCH (candidate r5c3). Types + signatures + pseudocode. Bodies are `not implemented`; the FIXED STEPS are executed in ./proofs (pi-durable 1.4.0 + faux).
 * Base: round-4 synthesis (../1st-design/sketch.ts). Rationale + "Defect fixes" table: ./rationale.md. Changes are tagged [R5].
 *
 * WHAT ROUND 5 CHANGED (one paragraph)
 *   (1) A job ends ONLY through one ordered path owned by the job task: CLOSE (one guarded commit writes `gw.close` in the lane transcript + tombstones the lane) -> ANNOUNCE (one idempotent wake to the Lead,
 *       derived from the gw.close entry) -> TERMINAL. The abort handler runs the same three steps. `gw.close` is absorbing: abort cannot change a closed job, nothing is announced that is not already committed. (F1)
 *   (2) The JOB is the only writer of Down into the lane (as it already was the only writer into the Lead). Lead tools only append a `gw.req` entry, guarded by "no gw.close yet", in one commit. (F5, F6)
 *   (3) A claim is current only if no Down entry/request is newer than it and the lane is idle with an empty inbox. Verify+close are one guarded commit that is refused if anything newer exists. (F5, F6, F7)
 *   (4) Ingress never merges threads: steer only if the live run's inputs are all from the same thread, else followUp; egress ids are `${answerEntryId}@${thread}`. (F4)
 *   (5) Result delivery: the Lead is the single voice for outcomes. `done/result/cancelled` templates are gone; one WAKE `ended` carries the committed result; raw files are attached by egress. (decision, see rationale)
 *   (6) /cancel removed (deferred). Nothing uses root.abort of the Lead. Surface = Discord bot mode. Lead/Lane are RoleDefs mapped onto Durable's per-conversation agent.
 *
 * PACKAGE SURFACE (package.json "exports": exactly two entries; src/internal unreachable from outside)
 *   "."        host:   createGateway
 *   "./plugin" author: GatewayPlugin, Surface, Command, SignalChecker, JobView, DoneSignal, SignalResult, GatewayEvent, RoleDef  (TYPES ONLY)
 *
 * FILE LAYOUT (core = 11 files, no cycles)
 *   src/index.ts, src/plugin.ts
 *   src/internal/vocab.ts   entry data types (Brief, DoneSignal, LaneEntry). Pure types.                                  -> -
 *   src/internal/view.ts    foldLane + viewJob (pure). THE owner of every state word.                                    -> vocab
 *   src/internal/report.ts  Report union, REPORT_POLICY, planReports (pure), LeadPort/leadPort (ONLY Lead writes).       -> vocab, view
 *   src/internal/facts.ts   readJob: the only reader of Durable for job facts (entries after cursor + pi.live/pi.inbox).  -> vocab, view
 *   src/internal/verify.ts  deterministic done-signal check.                                                             -> vocab
 *   src/internal/lane.ts    extension gw.lane (ask, progress, claim_done), openLane, requestDown (guarded), forwardDown. -> vocab
 *   src/internal/job.ts     task kind gw.job: setup -> handoff -> watch -> verify -> announce; abort handler.            -> facts, report, verify, lane
 *   src/internal/lead.ts    extension gw.lead (5 tools + rules section), RoleDef application.                            -> facts, report, lane
 *   src/internal/ingress.ts [R5] Surface -> Lead submit: thread-aware steer/followUp, owner/channel filter hook.        -> vocab
 *   src/internal/egress.ts  task gw.egress: Lead transcript -> Surface (thread-keyed Outbound ids, attachments).        -> vocab
 *   src/internal/gateway.ts boot order, plugin wiring, inspect.                                                          -> everything
 *   plugins/*  ops-log, subagent, command-signal, jobs-command, discord-surface [R5: DiscordBotClient/Listener], memory-surface (tests)
 *
 * DURABLE FACTS used (checked in 1.4.0 .d.ts/README and executed in ./proofs):
 *   rt.commit(cb) in a task: cb RETURNS THE TASK DECISION ({status,checkpoint}|terminal), not a value; Tx reads (scanEntries/doc/task) must come BEFORE the first Tx write (else "cannot read tables after the first table write");
 *   a task commit after abortTask's mark is rejected; the abort handler may still commit, may end the task `completed`, and runs only after everything the task OWNS (the lane) is aborted and idle (bottom-up);
 *   api.commit (tool) returns the callback value; submit(input) requestId dedupes; whenBusy followUp places one input per turn (separate runs, separate answers); steer joins the LIVE run (all steered inputs share ONE answer EntryId);
 *   docs["pi.live"].run = {taskId, inputs:[SubmissionId]} (absent when idle); docs["pi.inbox"].items = queued inputs; Submission.status(ctx) gives {entry, answer}; Conversation.entries ascending needs order:"ascending".
 */

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, EntryId, Extension, ReportInfo, Storage, TaskId } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/* ====================================================================================================
 * 0. USAGE
 * ==================================================================================================== */
async function hostMain() {
  const gateway = createGateway({
    storage, models, workspace: "/srv/gw/work", telemetry,
    roles: {                                                  // [R5] role definitions (O: skills/SOUL/memory deferred; `instructions` is the seam)
      lead: { model: { provider: "anthropic", modelId: "opus" }, instructions: "You are Kade's chief of staff. ..." },          // tools: fixed by core (exactly 5), NOT configurable
      lane: { model: { provider: "anthropic", modelId: "sonnet" }, instructions: "You do the delegated work. Report via ask/progress/claim_done." },   // + plugin lane tools; the 3 report tools are always added
    },
    policy: { informEveryMs: 15 * 60_000, pollMs: 1_000, maxConcurrentJobs: Infinity },
    plugins: [
      discordSurface({ ownerId: "...", channelId: "...", token: "..." }),   // [R5] agent-messenger bot mode; patterns from ~/.dori/discord-inbound.ts (owner/channel filter, ack reaction, backfill on reconnect)
      subagent(), commandSignal({ allow: ["grep", "wc"] }), jobsCommand(), opsLog({ file: "ops.jsonl" }),
    ],
  });
  await gateway.start();
}

/** End-to-end walk (R5 changes marked). Record written named at each step.
 *  (1) chat     Discord message -> ingress: owner/channel filter -> modeFor(m): steer iff the live Lead run's inputs are ALL from m.thread else followUp -> Lead.submit({input, requestId:in:<msgId>, entry:{gw.user,{thread}}}).
 *  (2) hand_off Lead tool: ONE commit createTask(gw.job,{key,brief,origin:{thread}},{background:true}).
 *  (3) job      setup commit (lane = owned conversation, explicit model/instructions/extensions) -> handoff (deliverDown gw.handoff, requestId job:<id>) -> watch.
 *  (4) revise / answer  Lead tool revise_job|answer_question -> lane.requestDown: ONE commit "if no gw.close in lane: append gw.req{type,text,call}" => "accepted" | "already_ended". [R5]
 *               watch tick forwards each gw.req to the lane as an input (requestId down:<reqEntryId>, entry gw.revise|gw.answer{req}). The job is the single writer of Down.
 *  (5) claim    lane claim_done appends gw.claim. watch: view=="verifying" only when the lane is IDLE (no pi.live.run, empty inbox), no pending gw.req, and the claim is newer than the last Down. [R5]
 *  (6) verify   run done-signal checks OUTSIDE a commit; then ONE guarded commit: re-read lane tail; if anything newer than the claim (req/revise/answer/claim/ask) -> back to watch (claim stale, nothing written).
 *               else append gw.verify; pass -> append gw.close{outcome:"completed", result} + tombstone(lane) and checkpoint announce; fail -> watch (Lead is woken with verify_failed, decides). [R5]
 *  (7) announce wake Lead with input{followUp, requestId end:<closeEntryId>, entry gw.report{ended,outcome,key,thread,close}} ; then commit terminal(outcome of the close entry). Idempotent; resumable after kill -9. [R5]
 *  (8) cancel   Lead tool cancel_job -> abortTask(job): Durable aborts the lane bottom-up and waits idle; abort handler = same path: close{cancelled} unless a gw.close exists -> announce -> terminal. [R5]
 *               cancel after a close: the close entry wins; the user gets "completed" (cancel_job result text says "already ended: completed"). One announce either way.
 *  (9) egress   answer of any settled Lead input (gw.user or gw.report wake) -> Surface to that input's thread; for `ended` it also attaches the job outputs named in gw.close. Outbound.id = `${answerEntryId}@${thread}`. [R5]
 *  (10) kill -9 start(): open -> ensureEgress -> resume(). Everything above is idempotent by requestId or by entry presence. One `recovered` wake per boot if any job was live.
 */

/* ====================================================================================================
 * 1. vocab.ts
 * ==================================================================================================== */
export type JobId = TaskId; export type JobKey = string;
export type DoneSignal =
  | { kind: "file"; path: string; check: "exists" | "nonempty" | { linesMatching: string; min: number } }
  | ({ kind: string } & Record<string, unknown>);
export type NonEmpty<T> = readonly [T, ...T[]];
export type Brief = { title: string; goal: string; context: string; constraints: readonly string[]; output: string; done: NonEmpty<DoneSignal> };
export type Origin = { surface: string; thread?: string; inbound?: string };

/** Lane transcript vocabulary (plain JSON; also the future bot contract). Placement kinds: Down inputs carry `req`; Up/ledger entries are appended invisibly. */
export type LaneEntry =
  | { kind: "gw.handoff"; data: { job: JobId; key: JobKey; brief: Brief; at: number } }                              // Down (placed input)
  | { kind: "gw.req"; data: { type: "revise" | "answer"; patch?: Partial<Brief>; text: string; ask?: EntryId; call: string; at: number } }   // [R5] Lead's REQUEST for a Down. invisible; written only by requestDown, guarded by "no gw.close"
  | { kind: "gw.revise"; data: { req: EntryId; patch: Partial<Brief>; text: string } }                               // Down (placed input), forwarded by the job from a gw.req
  | { kind: "gw.answer"; data: { req: EntryId; ask: EntryId; text: string } }                                        // Down (placed input)
  | { kind: "gw.ask"; data: { call: string; text: string; blocking: boolean; at: number } }                          // Up
  | { kind: "gw.progress"; data: { call: string; note: string; at: number } }                                        // Up
  | { kind: "gw.claim"; data: { call: string; summary: string; outputs: readonly string[]; at: number } }            // Up. a CLAIM
  | { kind: "gw.verify"; data: { claim: EntryId; results: readonly SignalResult[]; pass: boolean; at: number } }     // job only
  | { kind: "gw.close"; data: { outcome: "completed" | "failed" | "cancelled"; claim?: EntryId; result?: { summary: string; outputs: readonly string[] }; reason?: string; at: number } }   // [R5] job only. THE decided terminal state; absorbing
  | { kind: "gw.lane.status"; data: { state: "working" | "idle" | "lost" | "unknown"; at: number } };               // external lanes only
export type SignalResult = { signal: DoneSignal; ok: boolean; observed: string };
/** The Down kinds (placement of these entries defines "the brief changed"). ONE list; view, close guard and forwardDown derive from it. */
export const DOWN_KINDS = ["gw.handoff", "gw.revise", "gw.answer"] as const;

/* ====================================================================================================
 * 2. view.ts : the single owner of state words
 * ==================================================================================================== */
export type JobState = "running" | "awaiting_answer" | "blocked" | "verifying" | "not_done" | "cannot_verify" | "done" | "failed" | "cancelled";
export type BlockedWhy = "needs_answer" | "parked" | "lane_idle_no_claim" | "lane_error";
export type Ask = { id: EntryId; text: string; blocking: boolean; status: "open" | "answered" | "moot" };
export type JobView = {
  job: JobId; key: JobKey; group?: string; origin: Origin; state: JobState; why?: BlockedWhy | "lane_lost" | "lane_unknown";
  brief: Brief; asks: readonly Ask[]; progress: readonly { note: string; at: number }[]; subagents: readonly { conversation: ConversationId; lastActivityAt?: number }[];
  lastVerify?: Extract<LaneEntry, { kind: "gw.verify" }>["data"]; pendingDown: number /* gw.req not yet placed */;
  startedAt?: number; lastActivityAt?: number; result?: { summary: string; outputs: readonly string[] };
};
export type LaneFold = { cursor: EntryId | null; readonly _: unique symbol };
export declare function foldLane(prev: LaneFold | undefined, entries: readonly LaneEntry[]): LaneFold;
export type JobFacts = {
  job: { id: JobId; key: JobKey; group?: string; origin: Origin; startedAt?: number; outcome?: "completed" | "failed" | "aborted"; abortRequested: boolean; parked: boolean };
  fold: LaneFold; idle: "yes" | "no" | "unknown";           // [R5] idle = no pi.live.run AND empty pi.inbox (both read in ONE viewState); a lane in flight is never idle
};
/** Rules in priority order [R5: epoch = last placed Down; a claim/verify older than it is STALE]:
 *   gw.close present  -> its outcome (completed->done, failed, cancelled). ABSORBING: abortRequested and later entries cannot change it.
 *   abortRequested    -> cancelled.            parked -> blocked(parked).            idle unknown -> cannot_verify.
 *   open BLOCKING ask -> blocked(needs_answer)                                         (R1: from the entry, never from "the run ended")
 *   pendingDown>0 || idle=="no"  -> running                                           (a request not yet placed, or a lane run in flight)
 *   claim := latest gw.claim newer than the last Down;   ver := gw.verify for exactly that claim
 *     claim && !ver -> verifying | claim && ver.fail -> not_done | claim && ver.pass -> closing(done pending)
 *   open non-blocking ask -> awaiting_answer
 *   lane error settled for the last Down submission -> blocked(lane_error)   (UNVERIFIED: how model_error surfaces)
 *   else (idle, no pending, no open ask, NO CLAIM SINCE THE LAST DOWN) -> blocked(lane_idle_no_claim).     [F7]
 *  Keyed by `call`/EntryId, never by transcript position. */
export declare function viewJob(f: JobFacts, entries: readonly LaneEntry[]): JobView;

/* ====================================================================================================
 * 3. report.ts : the single owner of Lead write policy
 * ==================================================================================================== */
export type ReportKind =
  | "handoff" | "state"                                                   // operator history only
  | "ask" | "blocked" | "verify_failed" | "failed"                         // WAKE: Lead must decide
  | "ended"                                                                // [R5] WAKE: terminal outcome (completed|failed|cancelled) decided by gw.close; the Lead tells the user FIRST and delivers the result in conversation
  | "recovered"                                                            // [R5] WAKE, once per boot, only if a job was live
  | "progress" | "silence";                                                // INFORM: model-visible write + template notice, <= 1 per informEveryMs per job
export type Delivery = "operator" | "inform" | "wake";
export const REPORT_POLICY: Record<ReportKind, { delivery: Delivery; notice: boolean; gated?: "inform" }> = {
  handoff: { delivery: "operator", notice: false }, state: { delivery: "operator", notice: false },
  ask: { delivery: "wake", notice: false }, blocked: { delivery: "wake", notice: false }, verify_failed: { delivery: "wake", notice: false }, failed: { delivery: "wake", notice: false },
  ended: { delivery: "wake", notice: false },                                 // the Lead's answer to this input IS the user message (egress attaches raw outputs)
  recovered: { delivery: "wake", notice: false },
  progress: { delivery: "inform", notice: true, gated: "inform" }, silence: { delivery: "inform", notice: true, gated: "inform" },
};
/** Every wake is a Lead INPUT with entry {kind:"gw.report", data:{kind, key, thread: origin.thread, ref}} and requestId derived from the Durable record that caused it:
 *  ask:<entryId> | ver:<verifyEntryId> | end:<closeEntryId> | idle:<jobId>:<lastDownEntry> | rec:<bootId>. whenBusy is ALWAYS followUp (never merges into a user's run). A replay is a no-op. */
export type Report = { kind: ReportKind; job?: JobView; text: string; key: string; ref?: EntryId };
export type ReportMemo = { lastInformAt: number; lastState: JobState | null };
export declare function planReports(v: JobView, news: readonly LaneEntry[], now: number, memo: ReportMemo, informEveryMs: number): { reports: Report[]; memo: ReportMemo };
/** `ended` text is built from the gw.close entry ONLY: outcome, summary, outputs, verify observed. Nothing the Lead says is "ahead" of committed state. */
export declare function endedReport(job: JobView, close: Extract<LaneEntry, { kind: "gw.close" }> & { id: EntryId }): Report;
export interface LeadPort { report(r: Report, ctx: Context): Promise<void> }
export declare function leadPort(lead: unknown): LeadPort;

/* ====================================================================================================
 * 4. facts.ts / verify.ts / lane.ts
 * ==================================================================================================== */
export declare function readJob(h: unknown, job: JobId, resume: LaneFold | undefined, ctx: Context): Promise<{ facts: JobFacts; entries: LaneEntry[]; news: LaneEntry[] } | undefined>;
export type SignalEnv = { dir: string; readText(rel: string): Promise<string>; exists(rel: string): Promise<boolean>; signal: AbortSignal; exec(argv: readonly string[], opts?: { timeoutMs?: number }): Promise<{ code: number; stdout: string; stderr: string }> };
export declare function verify(signals: readonly DoneSignal[], checkers: ReadonlyMap<string, SignalChecker>, env: SignalEnv): Promise<SignalResult[]>;

/** [R5] The ONLY way a Lead tool asks for a Down. ONE commit: scan lane tail (reads first); if a gw.close exists -> "already_ended"; else append gw.req unless one with this `call` exists. Proven in proofs/p4.ts. */
export declare function requestDown(lane: ConversationId, req: Extract<LaneEntry, { kind: "gw.req" }>["data"], api: { commit: Function }, ctx: Context): Promise<"accepted" | "already_ended">;
/** [R5] Called ONLY by the job's watch tick: for each gw.req without a placed Down -> lane.submit({input, whenBusy:"steer", requestId:down:<reqId>, entry:{gw.revise|gw.answer,{req,...}}}). Idempotent. */
export declare function forwardDown(lane: unknown, reqs: readonly (LaneEntry & { id: EntryId })[], ctx: Context): Promise<void>;
export declare function openLane(tx: unknown, job: { id: JobId; key: JobKey; brief: Brief }, role: RoleDef, plugins: readonly GatewayPlugin[], cfg: { workspace: string }): Promise<ConversationId>;   // explicit model (R2)
export declare function tombstone(tx: unknown, lane: ConversationId): Promise<void>;     // configure(lane,{model:null}). A guard for LATER inputs only; it does NOT stop a run in flight (F5): idle-precondition + owner-abort do.
/** gw.lane extension: ask{text,blocking}, progress{note}, claim_done{summary,outputs}. Each appends one gw.* entry idempotently by callId (read-then-write in ONE api.commit). Always present; a RoleDef cannot remove it. */
export declare const LaneExtension: Extension;

/* ====================================================================================================
 * 5. job.ts : THE ORDERED PATH  close -> announce -> terminal   (task kind gw.job, background:true)
 * ==================================================================================================== */
export type JobStep =
  | { step: "setup" } | { step: "handoff"; lane: ConversationId }
  | { step: "watch"; lane: ConversationId; resume: { fold: LaneFold | undefined }; memo: ReportMemo }
  | { step: "verify"; lane: ConversationId; claim: EntryId }
  | { step: "announce"; lane: ConversationId; close: EntryId; outcome: "completed" | "failed" | "cancelled" };
/**
 *  watch    facts = readJob ; forwardDown(pending gw.req) ; v = viewJob ; planReports -> LeadPort (wakes except `ended`) ;
 *           v=="verifying" -> verify(claim) ; else commit(sleep pollMs, checkpoint).                                 (R3: short durable sleeps)
 *  verify   results = verify(brief.done)   (outside any commit)
 *           commit [guarded]:  reads: lane tail.  anything newer than `claim` of kind req/revise/answer/claim/ask -> decision watch (NO writes: the claim is stale)
 *                              writes: gw.verify{claim,results,pass} ; if pass: gw.close{completed, claim, result} + tombstone(lane) -> decision announce{close}   else decision watch
 *           (the guard runs in the same commit queue as requestDown => a request either lands before this commit (claim stale) or after it (requestDown sees gw.close and refuses).)
 *  announce LeadPort.report(endedReport(view, closeEntry))  [wake, requestId end:<closeId>] ; commit terminal(completed|failed|aborted per close.outcome).
 *  abort    (Durable has aborted the lane bottom-up and waited for idle) SAME PATH: commit [close{cancelled} + tombstone UNLESS a gw.close exists] -> announce -> terminal.
 *  code failure inside a phase: caught -> close{failed, reason} -> announce -> terminal(failed). An uncaught fault (Durable `faulted`) is reported by onReport(task_faulted) -> the gateway sends the SAME `ended` wake keyed end:<jobId>.
 */
export declare const JobTask: unknown;

/* ====================================================================================================
 * 6. roles + lead.ts
 * ==================================================================================================== */
/** [R5] A role = model + instructions + tools, mapped by core onto Durable's per-conversation agent (configure(tx, id, {model, extensions, ...})). Core fixes the invariants. */
export type ModelRef = { provider: string; modelId: string };
export type LeadRoleDef = { model: ModelRef; instructions?: string | Extension /* a Section extension: SOUL.md / memory seam (deferred) */ };            // NO tools field: the Lead's tools are exactly the 5 below
export type LaneRoleDef = { model: ModelRef; instructions?: string | Extension; extensions?: readonly Extension[] /* extra work tools; subagent plugin adds its own */ };
export type RoleDef = LeadRoleDef | LaneRoleDef;
/** Invariants enforced in ONE function applyRole(): Lead extensions array = [gw.lead] only (explicit array, host defaults never leak); Lane = [gw.lane, ...role.extensions, ...plugin lane extensions]. A lane without explicit model is a type error. */
export declare function applyRole(tx: unknown, conversation: ConversationId, role: RoleDef, kind: "lead" | "lane"): Promise<void>;
/** Lead tools: hand_off{...}, revise_job{key,patch,note?} -> requestDown(revise), answer_question{text,ask?} -> requestDown(answer), cancel_job{key} -> abortTask, job_status{key?} -> readJob+viewJob.
 *  revise_job/answer_question return "accepted (queued for the lane)" | "already ended: <outcome>" -- never claim "applied". [R5]
 *  Rules section: never invent facts; call job_status before status claims; on an `ended` wake: SAY the outcome first in one sentence, then deliver the result (use summary; outputs are attached automatically); do not repeat a notice the user already saw;
 *  on verify_failed read results then revise_job or ask the user. */
export type AskResolution = { ask: EntryId } | "ambiguous" | "none";
export declare function resolveAsk(open: readonly Ask[], hint: string | undefined): AskResolution;

/* ====================================================================================================
 * 7. ingress.ts / egress.ts  [R5]
 * ==================================================================================================== */
/** INGRESS (one function; proofs/p2.ts). owner/channel filter and ack reaction live in the Surface plugin. Core: dedupe (requestId in:<msgId>), then
 *    modeFor(m) = live Lead run? (docs["pi.live"].run.inputs -> Submission.status().entry -> entry.data.thread) all === m.thread ? "steer" : "followUp".
 *  Residual race (queued followUp becomes the live run between the read and the submit): the shared answer is still delivered to BOTH threads because Outbound ids carry the thread. */
export declare function modeFor(lead: unknown, m: InboundMessage, ctx: Context): Promise<"steer" | "followUp">;
/** EGRESS: ONE task, cursor checkpoint. For every settled Lead input (gw.user or gw.report wake): answer EntryId -> Surface.deliver({ id: `${answer}@${thread}`, to: thread of the input's entry, text, attachments? }).
 *  `ended` wake: attachments = gw.close.result.outputs resolved under the job dir (raw result preserved). Wake that settles `unanswered` (Lead run failed): template fallback "<key>: <outcome>. Result files attached." so an outcome is never lost.
 *  gw.report INFORM entries with notice:true (progress/silence) -> template notice to origin.thread. At-least-once; the Surface dedupes on out.id. */
export type Outbound = { id: string; to?: string; text: string; job?: JobKey; attachments?: readonly { path: string; name: string }[] };
export declare const EgressTask: unknown;

/* ====================================================================================================
 * 8. plugin.ts (PUBLIC, types only) + gateway.ts
 * ==================================================================================================== */
export type InboundMessage = { id: string; thread?: string; text: string; from?: string; at: number };
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }
/** First surface: Discord bot mode (agent-messenger DiscordBotClient/DiscordBotListener). Thread = Discord thread/channel id. On reconnect the plugin backfills missed messages and feeds them through sink.receive (core dedupes by id).
 *  2nd surface (iOS app) would need: pairing/auth, push for wakes, an ordered Outbound cursor for history sync, attachment download URLs, thread = conversation id. Core is unchanged. */
export interface Surface { readonly name: string; start(sink: SurfaceSink, signal: AbortSignal): Promise<void>; deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown"> }
export interface PluginApi { jobs(): Promise<readonly JobView[]>; job(key: JobKey): Promise<JobView | undefined> }
export type Command = { name: string; run(args: string, api: PluginApi, m: InboundMessage): Promise<string> };   // bypasses the Lead model. Core owns NO command in 1st ([R5] /cancel removed).
export type SignalChecker = { kind: string; check(signal: DoneSignal, env: SignalEnv): Promise<SignalResult> };
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; detail?: string; report?: ReportInfo["type"] }
  | { type: "msg"; at: number; dir: "in" | "out"; id: string; thread?: string; text: string; trace?: string };
export interface GatewayPlugin {
  readonly name: string; readonly surface?: Surface; readonly commands?: readonly Command[]; readonly checkers?: readonly SignalChecker[];
  readonly lane?: { readonly extensions?: readonly Extension[]; readonly external?: unknown /* D5, not built */ };
  readonly onEvent?: (e: GatewayEvent) => void;
}
export type Policy = { informEveryMs: number; pollMs: number; maxConcurrentJobs: number };
export type GatewayOptions = { storage: Storage; models: unknown; roles: { lead: LeadRoleDef; lane: LaneRoleDef }; workspace: string; telemetry?: TelemetryContext; plugins: readonly GatewayPlugin[]; policy?: Partial<Policy>; now?: () => number };
export interface Gateway {
  start(): Promise<void>; stop(): Promise<void>;
  readonly inspect: { jobs(): Promise<readonly JobView[]>; history(key: JobKey): Promise<readonly { at: number; state: JobState; why?: string }[]>; graph(): Promise<unknown> };
}
export declare function createGateway(o: GatewayOptions): Gateway;

/* ---- growth (nothing built) ----
 * 2nd: reliability-table verification attaches at step `verify` (guarded commit) + planReports; Brief.done already exists. iOS surface: see Surface doc.
 * Bots (3rd): LaneEntry is plain JSON {kind,data}; gw.req/gw.close are the handoff/report/escalate/ask contract; a RemoteBotLane plugin maps them to another bot's Surface; no shared store.
 * /cancel (deferred): must NOT use root.abort of the Lead (F2/F3); revisit as withdraw-by-submission or Lead-run-scoped abort.
 */
declare const storage: Storage, models: unknown, telemetry: TelemetryContext;
declare function discordSurface(o: object): GatewayPlugin; declare function subagent(): GatewayPlugin; declare function commandSignal(o: object): GatewayPlugin;
declare function jobsCommand(): GatewayPlugin; declare function opsLog(o: object): GatewayPlugin;
