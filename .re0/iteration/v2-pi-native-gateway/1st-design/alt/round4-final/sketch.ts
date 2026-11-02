/**
 * Gateway 1st milestone: FINAL ARCHITECT SKETCH (round 4 synthesis). Types + signatures + pseudocode. Bodies are `not implemented`. Nothing compiled.
 * Base: round-4 candidate r4c2 (cross-judge 32 vs 27/27/baseline 22). Grafts and fixes are tagged [GRAFT r4c1|r4c3] / [FIX judge]. Rationale: ./rationale.md.
 * Requirements: ../re0-memo.md "1st: 대화하며 작업을 맡기고 동시에 굴리기". Experiments R1-R7: ./spikes, ./compare-A-vs-durable-max.md.
 *
 * SHAPE IN ONE SENTENCE
 *   One Lead conversation delegates jobs; a job is one Durable background task that owns its Lane conversation; the Lane transcript (typed gw.* entries)
 *   is the only record of job facts; `viewJob` is a pure fold over Durable records; ONE module (report.ts) owns every write into the Lead.
 *
 * PACKAGE SURFACE (package.json "exports" has exactly two entries; everything under src/internal is unreachable from outside, so an import fails the build)
 *   "."        host:   createGateway
 *   "./plugin" author: GatewayPlugin, Surface, Command, SignalChecker, JobView, DoneSignal, SignalResult, GatewayEvent  (TYPES ONLY, zero runtime exports)
 *
 * FILE LAYOUT (core = 11 files; arrows = "imports"; no cycles)
 *   src/index.ts            export { createGateway }                                  -> internal/gateway
 *   src/plugin.ts           type-only re-exports                                      -> internal/vocab, internal/view
 *   src/internal/vocab.ts   entry data types, Brief, DoneSignal. Pure types.          -> (nothing)
 *   src/internal/view.ts    foldLane + viewJob (pure). THE owner of every state word. -> vocab
 *   src/internal/report.ts  Report union, REPORT_POLICY table, planReports (pure), send (Lead writes). THE owner of Lead write policy.  -> vocab, view
 *   src/internal/facts.ts   readJob: the only reader of Durable for job facts.        -> vocab, view
 *   src/internal/verify.ts  deterministic done-signal check (file kind in core).      -> vocab
 *   src/internal/lane.ts    extension "gw.lane" (ask, progress, claim_done); openLane; deliverDown. -> vocab
 *   src/internal/job.ts     task kind gw.job: the step machine.                        -> facts, report, verify, lane
 *   src/internal/lead.ts    extension "gw.lead": 5 tools + rules section.             -> facts, report, job, lane
 *   src/internal/egress.ts  task kind gw.egress: Lead transcript -> Surface.          -> vocab
 *   src/internal/gateway.ts boot order, core command /cancel, plugin wiring, inspect. -> everything above
 *   plugins/*               ops-log, subagent, command-signal, jobs-command, discord-surface, memory-surface (tests), external-lane (future). Import "./plugin" only.
 *
 * DURABLE FACTS relied on (checked against pi-durable 1.4.0 README/.d.ts and spikes exp1-8; UNVERIFIED marked inline):
 *   submit({type:"input"|"write", requestId, entry:{kind,data}, whenBusy}); requestId dedupes per conversation; a write with only kind+data appends at once and
 *   is invisible to the model; a write with `model` waits for the next boundary; scanEntries/Conversation.entries(query{minEntryId inclusive}, limit, cursor, ctx);
 *   rt.commit(() => ({status:"sleeping", until, checkpoint})); createConversation({ownership:{kind:"task",taskId}}); configure(tx, id, {model, extensions, ...});
 *   abortTask; Conversation.abort; compact(); settings.compaction auto; Tx.appendEntry; docs["pi.live"], docs["pi.inbox"]; HarnessOptions.telemetry/onReport.
 */

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, EntryId, Extension, ReportInfo, Storage, TaskId } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/* ====================================================================================================
 * 0. USAGE (the spec; everything below is derived from it)
 * ==================================================================================================== */

/** 0.1 Host composition. Plain objects; no loader, no registry, no Chord host (see O1). */
async function hostMain() {
  const gateway = createGateway({
    storage, models, model,                       // Durable inputs; `model` is used for the Lead and the default Lane (a Lane always gets an explicit model, R2)
    workspace: "/srv/gw/work",                    // single owner of job directories: <workspace>/<jobKey>/ is the Lane cwd AND the root of file signals
    telemetry,                                    // optional: Harness telemetry (Durable carriers do the correlation)
    policy: { informEveryMs: 15 * 60_000, pollMs: 1_000, maxConcurrentJobs: Infinity },   // every field optional
    plugins: [
      discordSurface({ channel: "..." }),         // exactly one surface in 1st (start() throws on 0 or 2)
      subagent(),                                 // gives the LANE a `subagent` tool (never the Lead)
      commandSignal({ allow: ["grep", "wc"] }),   // adds done-signal kind "command"
      jobsCommand(),                              // `/jobs`: deterministic status without the Lead model
      opsLog({ file: "ops.jsonl" }),              // onEvent sink: operator ops + conversation log
    ],
  });
  await gateway.start();
  process.on("SIGTERM", () => void gateway.stop());
}

/** 0.2 Plugin author: a plain object. No Tx, no Harness, no way to write job state or the Lead. Reads via api.jobs(). */
import type { GatewayPlugin, SignalChecker, Command, GatewayEvent } from "./plugin.ts";
export const wordCountSignal: SignalChecker = {
  kind: "wordcount",
  // done signal the Lead may write: {kind:"wordcount", path:"report.md", min:800}
  check: async (s, env) => {
    const text = await env.readText(String(s["path"]));                // env = confined to the job dir; throws on escape
    const n = text.split(/\s+/).filter(Boolean).length;
    return { signal: s, ok: n >= Number(s["min"]), observed: `${n} words` };
  },
};
export const exampleSurface = (/* options */): GatewayPlugin => ({
  name: "example-surface",
  surface: {
    name: "example",
    start: async (sink, signal) => { /* on message: await sink.receive({ id, thread, text, at }); on link state: sink.status("down") */ },
    deliver: async (out, signal) => "delivered",                       // at-least-once; out.id is a stable EntryId: dedupe on it
  },
  checkers: [wordCountSignal],
  commands: [{ name: "/jobs", run: async (_args, api) => (await api.jobs()).map((j) => `${j.key}: ${j.state}`).join("\n") } satisfies Command],
  onEvent: (e: GatewayEvent) => { /* ops / msg events; never a source of truth */ },
});

/** 0.3 End-to-end walk. Each step names the Durable record written. R-numbers = experiment rules.
 *  (1) chat      surface sink.receive({id:"m1", thread:"t7", text}) -> gateway: not a command -> Lead.submit({type:"input", whenBusy:"steer", requestId:"in:discord:m1",
 *                entry:{kind:"gw.user", data:{surface, thread}}}). Steer during a Lead tool round joins that run (R5). Span gw.inbound links Durable's trace carrier.
 *  (2) hand_off  Lead tool hand_off{title, goal, context, constraints, output, done:[...>=1], group?}: ONE commit = createTask(gw.job,{key,brief,origin,group},{background:true}).
 *                Several calls in one Lead run = fan-out. Rejected only if live jobs >= policy.maxConcurrentJobs. Operator write gw.report{handoff} (invisible).
 *  (3) job       step setup: commit [openLane: createConversation(owner=job) + configure(lane agent: model, cwd=<workspace>/<key>, extensions=[gw.lane,...plugin lane tools])].
 *                step handoff: deliverDown(lane, gw.handoff{brief}) requestId job:<id>; commit -> watch.
 *  (4) chat      Lead is free (job is background). Lead answers; egress delivers the answer exactly (submission.answer EntryId).
 *  (5) watch     each tick (sleep poll, R3): facts = readJob(resume) OUTSIDE a commit; plan = planReports(view, delta, now, memo); port.report each (deterministic requestId);
 *                commit({status:"sleeping", until: now+pollMs, checkpoint}). progress/silence = INFORM at most once per informEveryMs per job.
 *  (6) ask       lane tool ask{text, blocking}: appendEntry(lane, gw.ask). blocking => viewJob state blocked(needs_answer) from the OPEN ENTRY (R1), terminate is best effort.
 *                planReports -> WAKE report keyed ask:<entryId>; Lead answers from context or asks the user; Lead tool answer_question -> deliverDown(gw.answer) (steer).
 *  (7) revise    Lead tool revise_job{key, patch} -> deliverDown(gw.revise); effective brief = handoff folded with placed revisions (viewJob).
 *  (8) claim     lane tool claim_done{summary, outputs}: appendEntry(gw.claim) + terminate. watch sees it -> step verify: verify(brief.done) -> commit [appendEntry(lane, gw.verify)].
 *                pass -> step finish: INFORM done (template, notice) THEN INFORM result (notice); then ONE commit [tombstone lane (R2), terminal completed]. Order = tell first, then result.
 *                fail -> WAKE verify_failed (keyed by the gw.verify entry) with per-signal observed text; Lead decides: revise_job (concrete fix) or asks the user. No auto retry; step returns to watch.
 *  (9) /cancel   gateway command (no model) = cancelRun [FIX judge risk 1]: snapshot docs["pi.inbox"] ; root.abort() (Lead run only; jobs survive, R4) ;
 *                every withdrawn gw.report WAKE is re-submitted with requestId `${key}:after:${cancelId}` (a withdrawn requestId cannot be reused) ;
 *                withdrawn gw.user inputs are listed in a template reply so the user can resend. Job wake reports are never lost to a /cancel.
 *  (10) cancel a job  Lead tool cancel_job{key} -> harness.abortTask(job): bottom-up (subagents, lane run), then job abort handler: INFORM cancelled, then ONE commit [tombstone lane, terminal aborted].
 *  (11) kill -9  start(): open -> ensureEgress -> resume(). Jobs resume from checkpoints; a cancelled job runs only its abort handler; every Lead write is idempotent by requestId.
 *                One INFORM `recovered` per boot if any job was live or any withdrawn/queued work exists.
 */

/* ====================================================================================================
 * 1. vocab.ts : entry vocabulary (PRIVATE; selected types re-exported from plugin.ts)
 * ==================================================================================================== */

export type JobId = TaskId;
export type JobKey = string;                       // human alias minted by hand_off, unique among LIVE jobs (checked in the creating commit)

/** File kinds are core. Other kinds are SignalChecker plugins; an unknown kind FAILS CLOSED ("no checker for kind X"). */
export type DoneSignal =
  | { kind: "file"; path: string /* relative to the job dir */; check: "exists" | "nonempty" | { linesMatching: string; min: number } }
  | ({ kind: string } & Record<string, unknown>);
export type NonEmpty<T> = readonly [T, ...T[]];
/** `done` is non-empty by TYPE: a delegation without done signals cannot be constructed. `context` is authored by the Lead model (O3). */
export type Brief = { title: string; goal: string; context: string /* Lead-authored, <= 8000 chars, validated at the tool boundary [GRAFT r4c3] */; constraints: readonly string[]; output: string; done: NonEmpty<DoneSignal> };
export type Origin = { surface: string; thread?: string; inbound?: string };   // where notices go; the Lead's own answers go to the thread of the input they answer

/** Lane transcript vocabulary. Plain JSON, so it is also the future bot hand-off contract. Down = Lead->Lane; Up = Lane->Lead (written by Lane tools, or by an external-lane adapter). */
export type LaneEntry =
  | { kind: "gw.handoff"; data: { job: JobId; key: JobKey; brief: Brief; at: number } }           // Down
  | { kind: "gw.revise"; data: { patch: Partial<Brief>; note?: string; at: number } }             // Down
  | { kind: "gw.answer"; data: { ask: EntryId; text: string; at: number } }                       // Down
  | { kind: "gw.ask"; data: { call: string; text: string; blocking: boolean; at: number } }       // Up
  | { kind: "gw.progress"; data: { call: string; note: string; at: number } }                     // Up. free text; no percentage field exists
  | { kind: "gw.claim"; data: { call: string; summary: string; outputs: readonly string[]; at: number } }   // Up. a CLAIM, never "done"
  | { kind: "gw.verify"; data: { claim: EntryId; results: readonly SignalResult[]; pass: boolean; at: number } }   // written by the job task only
  | { kind: "gw.lane.status"; data: { state: "working" | "idle" | "lost" | "unknown"; at: number } };   // external lanes only; overrides pi.live
export type SignalResult = { signal: DoneSignal; ok: boolean; observed: string };      // observed = what was actually read, so the Lead can judge a fix

/* ====================================================================================================
 * 2. view.ts : the single owner of state words (pure; no Durable import)
 * ==================================================================================================== */

export type JobState = "running" | "awaiting_answer" | "blocked" | "verifying" | "not_done" | "cannot_verify" | "done" | "failed" | "cancelled";
export type BlockedWhy = "needs_answer" | "parked" | "lane_idle_no_claim" | "lane_error";
export type Ask = { id: EntryId; text: string; blocking: boolean; status: "open" | "answered" | "moot" };
export type JobView = {
  job: JobId; key: JobKey; group?: string; origin: Origin;
  state: JobState; why?: BlockedWhy | "lane_lost" | "lane_unknown";
  brief: Brief;                                              // effective brief (handoff + placed revisions)
  asks: readonly Ask[];
  progress: readonly { note: string; at: number }[];         // newest last, bounded
  subagents: readonly { conversation: ConversationId; lastActivityAt?: number }[];
  lastVerify?: Extract<LaneEntry, { kind: "gw.verify" }>["data"];
  queued: readonly { kind: "gw.revise" | "gw.answer"; requestId?: string }[];   // submitted, not yet placed
  startedAt?: number; lastActivityAt?: number; result?: { summary: string; outputs: readonly string[] };
};

/** Incremental fold over typed lane entries. A CACHE: dropping it and refolding from entry 0 gives the identical view (the pull path always does). Bounded: open asks + last N progress. */
export type LaneFold = { cursor: EntryId | null; /* opaque, bounded */ readonly _: unique symbol };
export declare function foldLane(prev: LaneFold | undefined, entries: readonly LaneEntry[]): LaneFold;

/** Everything viewJob may look at. Built by facts.ts. `live`: Durable docs["pi.live"].run defined (unknown if the lane cannot be read). */
export type JobFacts = {
  job: { id: JobId; key: JobKey; group?: string; origin: Origin; startedAt?: number; outcome?: "completed" | "failed" | "aborted"; abortRequested: boolean; parked: boolean };
  fold: LaneFold; live: "yes" | "no" | "unknown"; queued: JobView["queued"]; subagents: JobView["subagents"];
};
/** Rules, in priority order:
 *   cancelled : outcome aborted OR abortRequested (absorbing: later entries cannot change it).   failed: outcome failed.   done: outcome completed.
 *   parked -> blocked(parked) | live unknown -> cannot_verify | open BLOCKING ask -> blocked(needs_answer) (R1: from the entry, never from "the run ended")
 *   | latest claim without a later verify -> verifying | latest verify failed and no later lane activity -> not_done | open non-blocking ask -> awaiting_answer
 *   | lane error settled for the last Down submission -> blocked(lane_error) (UNVERIFIED: how a model_error surfaces on the lane submission)
 *   | !live && no open ask && no claim -> blocked(lane_idle_no_claim) | else running.
 *  Keyed by `call`, never by transcript position (R6: transcript order = commit order). */
export declare function viewJob(f: JobFacts): JobView;

/* ====================================================================================================
 * 3. report.ts : the single owner of Lead write policy
 * ==================================================================================================== */

/** Every reason the gateway ever writes into the Lead. ONE list; the table below is checked exhaustively (Record<ReportKind,...>), so adding a kind without a policy fails the build. */
export type ReportKind =
  | "handoff" | "state"                                                    // operator history only
  | "ask" | "blocked" | "verify_failed" | "failed"                         // WAKE: the Lead must decide or answer
  | "progress" | "silence" | "done" | "result" | "cancelled" | "recovered"; // INFORM: Lead model sees it at its next boundary; user gets a notice
export type Delivery = "operator" | "inform" | "wake";
export const REPORT_POLICY: Record<ReportKind, { delivery: Delivery; notice: boolean; gated?: "inform" }> = {
  handoff:       { delivery: "operator", notice: false },
  state:         { delivery: "operator", notice: false },                  // state-change history (operator query); not truth
  ask:           { delivery: "wake",     notice: false },                  // the Lead's answer/question IS the user-facing message
  blocked:       { delivery: "wake",     notice: false },
  verify_failed: { delivery: "wake",     notice: false },
  failed:        { delivery: "wake",     notice: false },
  progress:      { delivery: "inform",   notice: true, gated: "inform" },  // <= 1 per informEveryMs per job, shared with silence
  silence:       { delivery: "inform",   notice: true, gated: "inform" },  // quiet for informEveryMs: template from the REAL view, never "still working"
  done:          { delivery: "inform",   notice: true },                   // tell first ...
  result:        { delivery: "inform",   notice: true },                   // ... then deliver
  cancelled:     { delivery: "inform",   notice: true },
  recovered:     { delivery: "inform",   notice: true },
};
/* `notice` is the ONLY flag egress reads for gateway reports [GRAFT r4c1: one egress rule]. Wake rows have notice:false because the Lead's own answer is the user message. */
/** Realisation: operator = submit write {kind,data} (appended at once, model blind); inform = submit write {kind,data,model} (placed at next boundary, no run);
 *  wake = submit input {whenBusy:"followUp", entry}. requestId is ALWAYS derived from the Durable record that caused it, so a replay is a no-op. */
export type Report = { kind: ReportKind; job?: JobView; text: string; key: string /* e.g. ask:<entryId>, ver:<entryId>, res:<jobId>, idle:<jobId>:<lastEntry> */ };
export type ReportMemo = { lastInformAt: number; lastState: JobState | null };      // lives in the job checkpoint (an optimization; truth is the transcript)
/** PURE. Decides which reports a tick owes, given the view, newly folded entries, time, memo. Template wording lives here (OPEN: model-voiced via policy.voice). */
export declare function planReports(v: JobView, news: readonly LaneEntry[], now: number, memo: ReportMemo, informEveryMs: number): { reports: Report[]; memo: ReportMemo };
/** Consumer-owned port [GRAFT r4c3]: job.ts depends on this one method, not on the Lead module, so the job machine is testable with a fake. */
export interface LeadPort { report(r: Report, ctx: Context): Promise<void> }
/** The only implementation: maps Delivery -> one Lead.submit (operator write / inform write / wake input) with requestId = r.key. */
export declare function leadPort(leadConversation: unknown): LeadPort;

/* ====================================================================================================
 * 4. facts.ts / verify.ts / lane.ts (PRIVATE)
 * ==================================================================================================== */

/** The only Durable reader for job facts. Outside commits. `resume` = checkpoint cache; absent (pull path) = full refold of gw.* entries (page cursor). Cost O(new entries) on the watch path (R7). */
export declare function readJob(h: unknown, job: JobId, resume: LaneFold | undefined, ctx: Context): Promise<{ facts: JobFacts; news: LaneEntry[] } | undefined>;

/** Deterministic. Never the Lead model. `env` confines every read to <workspace>/<key>/ (realpath-checked). Core: file kinds. Unknown kind: ok:false, "no checker for kind X". */
export type SignalEnv = { dir: string; readText(rel: string): Promise<string>; exists(rel: string): Promise<boolean>; signal: AbortSignal;
  /** [GRAFT r4c1, judge E6] process execution goes through Durable's ExecutionEnv (cwd = job dir, argv, no shell, timeout); output bounded with chord/output.
   *  Core never calls it; only checker plugins (e.g. commandSignal with a host-set argv[0] allowlist). Not a sandbox. */
  exec(argv: readonly string[], opts?: { timeoutMs?: number }): Promise<{ code: number; stdout: string; stderr: string }> };
export declare function verify(signals: readonly DoneSignal[], checkers: ReadonlyMap<string, SignalChecker>, env: SignalEnv): Promise<SignalResult[]>;

/** Lane contract = transcript vocabulary. These two functions are the only places that know HOW Down entries travel and HOW a lane is born. */
export declare function openLane(tx: unknown, job: { id: JobId; key: JobKey; brief: Brief }, plugins: readonly GatewayPlugin[], cfg: { model: unknown; workspace: string }): Promise<ConversationId>;
export declare function deliverDown(lane: unknown, e: Extract<LaneEntry, { kind: "gw.handoff" | "gw.revise" | "gw.answer" }>, requestId: string, ctx: Context): Promise<void>;   // input submission, whenBusy steer, entry = e
export declare function tombstone(tx: unknown, lane: ConversationId): Promise<void>;   // configure(lane,{model:null}); VERIFIED exp6. Called ONLY from the job's terminal commits (R2).
/** Extension "gw.lane" (explicit array; host defaults never leak in): ask{text,blocking}, progress{note}, claim_done{summary,outputs}. Each only appendEntry(lane, gw.*); replay "safe".
 *  ask(blocking)/claim_done return control.terminate (R1: best effort; state never depends on it). Subagents (plugin tool) are task-owned, foreground, created with extensions.remove [subagent, gw.lane]. */
export declare const LaneExtension: Extension;

/* ====================================================================================================
 * 5. job.ts : the step machine (task kind `gw.job`, background:true in the Lead's scope)
 * ==================================================================================================== */

type Resume = { fold: LaneFold | undefined };
export type JobStep =
  | { step: "setup" }
  | { step: "handoff"; lane: ConversationId }
  | { step: "watch";  lane: ConversationId; resume: Resume; memo: ReportMemo }
  | { step: "verify"; lane: ConversationId; claim: EntryId; resume: Resume; memo: ReportMemo }
  | { step: "finish"; lane: ConversationId; claim: EntryId };
/**
 *  setup    commit[ lane = scanConversations({ownerTaskId}) ?? openLane(...) ]                                   -> handoff            (idempotent by owner scan)
 *  handoff  deliverDown(lane, gw.handoff, "job:<id>")  ;  commit -> watch(resume: undefined)                       (idempotent by requestId)
 *  watch    {facts,news} = readJob(resume) ; v = viewJob(facts)
 *             if news contains a claim with no later verify                    -> commit -> verify
 *             {reports, memo} = planReports(v, news, now, memo) ; for r of reports: port.report(r)              (each idempotent)
 *             commit({status:"sleeping", until: now + pollMs, checkpoint: watch{resume: facts.fold, memo}})     (R3: never wait in memory; abort mark rejects this commit)
 *  verify   results = verify(brief.done) ; commit[ appendEntry(lane, gw.verify{claim, results, pass}) unless one exists for claim ]
 *             pass -> finish ; fail -> watch (the WAKE verify_failed is produced by planReports from the gw.verify entry)
 *  finish   port.report(done) ; port.report(result) ; commit[ tombstone(lane) ; terminal completed ]               (one commit ends the job: no window where the lane can run again)
 *  abort    (handler, after owned work is gone) port.report(cancelled) ; commit[ tombstone(lane) ; terminal aborted ]
 *  Task-level code failure -> Durable outcome failed; onReport(task_failed|task_parked) -> gateway sends WAKE failed/blocked(parked).
 */
export declare const JobTask: unknown;

/* ====================================================================================================
 * 6. lead.ts : the Lead extension (root conversation; explicit extension array; NO work tools)
 * ==================================================================================================== */
/** Tools (names fixed by the user decision):
 *   hand_off{title, goal, context, constraints[], output, done: NonEmpty<DoneSignal>, group?}   -> described above (2)
 *   revise_job{key, patch, note?}      pre-check not terminal/marked; deliverDown(gw.revise, requestId rev:<callId>); post-check marked -> withdraw
 *   answer_question{text, ask?}        resolveAsk(open asks, hint) ; deliverDown(gw.answer, requestId ans:<ask>)
 *   cancel_job{key}                    harness.abortTask(job) -> "cancelling"
 *   job_status{key?}                   readJob(no resume) + viewJob: THE source for any status claim (pull)
 *  Section gw.rules: never invent facts, ask; no external actions; call job_status before claiming status; queued != applied; `done` signals are mandatory (propose, confirm if unclear);
 *  on verify_failed read results then revise_job or ask the user; do not repeat a done/result notice the user already received. */
export type AskResolution = { ask: EntryId } | "ambiguous" | "none";
export declare function resolveAsk(open: readonly Ask[], hint: string | undefined): AskResolution;   // DEFERRED seam: default = the single open ask

/* ====================================================================================================
 * 7. plugin.ts (PUBLIC, types only) + gateway.ts
 * ==================================================================================================== */

export type InboundMessage = { id: string; thread?: string; text: string; from?: string; at: number };
export type Outbound = { id: string; to?: string; text: string; job?: JobKey };
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }
export interface Surface {
  readonly name: string;
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;   // at-least-once; dedupe on out.id
}
export interface PluginApi { jobs(): Promise<readonly JobView[]>; job(key: JobKey): Promise<JobView | undefined> }   // read-only
export type Command = { name: string; run(args: string, api: PluginApi, m: InboundMessage): Promise<string> };        // template reply; bypasses the Lead model. Core owns "/cancel"; a collision throws at start().
export type SignalChecker = { kind: string; check(signal: DoneSignal, env: SignalEnv): Promise<SignalResult> };
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; detail?: string; report?: ReportInfo["type"] }
  | { type: "msg"; at: number; dir: "in" | "out"; id: string; thread?: string; text: string; trace?: string };   // conversation log = what crossed the Surface
export interface GatewayPlugin {
  readonly name: string;
  readonly surface?: Surface; readonly commands?: readonly Command[]; readonly checkers?: readonly SignalChecker[];
  /** Lane tools/sections (Durable Extensions) and, for an external-harness lane, a hook that creates adapter tasks owned by the job inside the setup commit (D5; not built). */
  readonly lane?: {
    readonly extensions?: readonly Extension[];
    /** D5 external-harness lane (not built) [GRAFT r4c3]: caps say what recovers; onOpen creates the adapter task (owned by the job) in the setup commit;
     *  the adapter reports through methods, never by writing gw.* entries itself, so the vocabulary stays private. */
    readonly external?: { readonly caps: { idempotentDelivery: boolean; execution: "durable" | "external" };
      onOpen(tx: unknown, job: { id: JobId; lane: ConversationId }, report: LaneReport): Promise<void> };
  };
  readonly onEvent?: (e: GatewayEvent) => void;
}
/** Given BY core to an external-lane adapter: the only way it reports. Core turns calls into gw.* lane entries (deduped by `call`). */
export interface LaneReport { ask(call: string, text: string, blocking: boolean): Promise<void>; progress(call: string, note: string): Promise<void>;
  claim(call: string, summary: string, outputs: readonly string[]): Promise<void>; status(s: "working" | "idle" | "lost" | "unknown"): Promise<void> }
export type Policy = { informEveryMs: number; pollMs: number; maxConcurrentJobs: number; voice?: (r: Report) => string /* OPEN */ };
export type GatewayOptions = { storage: Storage; models: unknown; model: { provider: string; modelId: string }; workspace: string; telemetry?: TelemetryContext; plugins: readonly GatewayPlugin[]; policy?: Partial<Policy>; now?: () => number };
export interface Gateway {
  /** Boot (idempotent): validate plugins (1 surface, unique names/kinds/commands) -> registry.install(gw.lead, gw.lane, gw.job, gw.egress, plugin lane extensions) -> Harness.open({registry,
   *  telemetry, onReport, settings:{compaction:{enabled:true}}, now}) -> Lead = root({agent:{model, extensions:[gw.lead]}}) -> ensureEgress -> resume() -> recovered report (if any) -> surface.start. */
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly inspect: { jobs(): Promise<readonly JobView[]>; history(key: JobKey): Promise<readonly { at: number; state: JobState; why?: string }[]> /* from operator `state` reports */; graph(): Promise<unknown> };
}
export declare function createGateway(o: GatewayOptions): Gateway;

/** egress.ts: ONE task per Gateway (one surface). checkpoint {cursor}. Pump (outside commit, sleep poll): Lead entries after cursor ->
 *   (a) gw.report with notice:true -> Surface.deliver to origin.thread ; (b) the assistant answer EntryId of a settled gw.user submission -> deliver to that input's thread (exact; no "final text" guess).
 *  then commit(cursor). At-least-once; Outbound.id = EntryId. Emits {type:"msg", dir:"out"} after deliver. */
export declare const EgressTask: unknown;

/* ---- growth (nothing built) ----
 * 2nd: reliability-table verification and retry policy attach at step `verify` + `planReports` (criteria already exist as Brief.done); lead->lane supervision uses the same entries.
 * Bots (3rd): LaneEntry is plain JSON {kind,data}; a RemoteBotLane = plugin with lane.onOpen creating an adapter task that maps Down/Up entries to another bot's Surface; no shared store.
 */

declare const storage: Storage, models: unknown, model: { provider: string; modelId: string }, telemetry: TelemetryContext;
declare function discordSurface(o: object): GatewayPlugin; declare function subagent(): GatewayPlugin; declare function commandSignal(o: object): GatewayPlugin;
declare function jobsCommand(): GatewayPlugin; declare function opsLog(o: object): GatewayPlugin;
