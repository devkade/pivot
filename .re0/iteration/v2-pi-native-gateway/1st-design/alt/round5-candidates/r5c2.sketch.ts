/**
 * Gateway 1st milestone: ROUND-5 REVISION of the round-4 sketch (fixes interrogate F1,F4,F5,F6,F7; /cancel removed; Discord bot surface; roles; result delivery).
 * Types + signatures + pseudocode. Bodies are `not implemented`. Nothing here is compiled; the FIXES are proven by ./proofs/*.ts (pi-durable 1.4.0 + faux). Rationale: ./rationale.md.
 * Tags: [R5] = changed in round 5. Everything untagged is the round-4 shape and still holds.
 *
 * SHAPE IN ONE SENTENCE
 *   One Lead conversation delegates jobs; a job is one Durable background task that owns its Lane conversation; the Lane transcript (typed gw.* entries)
 *   is the only record of job facts; `viewJob` is a pure fold over Durable records; ONE module (report.ts) owns every write into the Lead.
 *   [R5] A job ends in exactly ONE decision commit (guard + verdict + lane freeze); done is told by the LEAD, woken by the job; there is no /cancel and nothing aborts the Lead.
 *
 * PACKAGE SURFACE (package.json "exports": exactly two entries; src/internal is unreachable from outside)
 *   "."        host:   createGateway
 *   "./plugin" author: GatewayPlugin, Surface, Command, SignalChecker, JobView, DoneSignal, SignalResult, GatewayEvent, RoleDef  (TYPES ONLY)
 *
 * FILE LAYOUT (core = 11 files; no cycles)
 *   src/index.ts            export { createGateway }
 *   src/plugin.ts           type-only re-exports
 *   src/internal/vocab.ts   entry data types, Brief, DoneSignal. Pure types.
 *   src/internal/view.ts    foldLane + viewJob (pure). THE owner of every state word. Owns "fresh claim" and "busy".
 *   src/internal/report.ts  Report union, REPORT_POLICY, planReports (pure), leadPort. THE owner of Lead write policy.
 *   src/internal/facts.ts   readJob (outside commits) + laneQuietTx (inside the decision commit): the only readers of pi.live / pi.inbox.
 *   src/internal/verify.ts  deterministic done-signal check (file kind in core).
 *   src/internal/lane.ts    extension "gw.lane"; openLane; deliverDown; freeze. [R5] freeze() is called ONLY by the decision commit and the abort handler.
 *   src/internal/roles.ts   [R5] LEAD_ROLE / LANE_ROLE: role definition -> Durable agent config (model, instructions, extensions, cwd). Core invariants live here.
 *   src/internal/job.ts     task kind gw.job: setup -> handoff -> watch -> verify(decision commit) -> announce.  abort handler.
 *   src/internal/lead.ts    extension "gw.lead": 5 tools + rules section.
 *   src/internal/egress.ts  task gw.egress: Lead transcript -> Surface.  [R5] fan-out per thread.
 *   src/internal/gateway.ts boot order, plugin wiring, inspect.   [R5] no /cancel.
 *   plugins/*               ops-log, subagent, command-signal, jobs-command, discord-bot-surface, memory-surface (tests), external-lane (future). Import "./plugin" only.
 *
 * DURABLE FACTS relied on (VERIFIED in round 5 by ./proofs unless marked): Tx.doc(LiveDoc|InboxDoc, lane) readable inside a commit (laneQuietTx); a run-invocation commit is rejected once the task has
 *   an abort mark; abort handler may commit outcome "completed"; h.waitForTask resolves with the abort handler's outcome; submit input {whenBusy:"followUp", requestId} dedupes; tx.submissionByRequest;
 *   configure(tx, lane, {model:null}) takes effect for NEW requests only (an in-flight lane tool still executes: t4) => quiet-before-freeze is mandatory.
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
    roles: { lead: { instructions: ["SOUL.md"] /* seam only: file section, deferred */ }, lane: {} },   // [R5] optional overrides; core invariants cannot be removed (see roles.ts)
    policy: { informEveryMs: 15 * 60_000, pollMs: 1_000, maxConcurrentJobs: Infinity },   // every field optional
    plugins: [
      discordBotSurface({ token, ownerId, channelId }),   // [R5] agent-messenger DiscordBotClient/DiscordBotListener (see 7); exactly one surface in 1st (start() throws on 0 or 2)
      subagent(),                                 // gives the LANE a `subagent` tool (never the Lead)
      commandSignal({ allow: ["grep", "wc"] }),   // adds done-signal kind "command"
      jobsCommand(),                              // `/jobs`: deterministic status without the Lead model (core ships NO commands; /cancel is deferred)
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

/** 0.3 End-to-end walk. Each step names the Durable record written. [R5] = changed.
 *  (1) chat      surface sink.receive({id:"m1", thread:"t7", text}) -> gateway: not a command -> Lead.submit({type:"input", whenBusy:"steer", requestId:"in:discord:m1",
 *                entry:{kind:"gw.user", data:{surface, thread, req:"in:discord:m1"}}}). Steer during a Lead tool round joins that run (R5 rule); [R5] two steered inputs share ONE answer: egress fans it out per thread (F4).
 *  (2) hand_off  Lead tool hand_off{title, goal, context, constraints, output, done:[...>=1], group?}: ONE commit = createTask(gw.job,{key,brief,origin,group},{background:true}). Fan-out = several calls.
 *  (3) job       setup: commit [openLane: createConversation(owner=job) + configure(LANE_ROLE: explicit model, cwd=<workspace>/<key>, extensions=[gw.lane,...])]. handoff: deliverDown(gw.handoff) requestId job:<id>.
 *  (4) chat      Lead is free (job is background); egress delivers each answer to the thread(s) of the input(s) it answered.
 *  (5) watch     each tick (sleep poll, R3): facts = readJob(resume) OUTSIDE a commit; plan = planReports; Lead writes (deterministic requestId); commit sleeping.
 *  (6) ask       lane tool ask{text, blocking}: blocking => blocked(needs_answer) from the OPEN ENTRY (R1). planReports -> WAKE ask:<entryId>; Lead answers or asks the user; answer_question -> deliverDown(gw.answer).
 *  (7) revise    Lead tool revise_job{key, patch} -> deliverDown(gw.revise). [R5] Any Down entry (handoff|revise|answer) makes every OLDER claim stale (F6); revise_job reports refused if the lane is frozen.
 *  (8) claim     lane tool claim_done: appendEntry(gw.claim) + terminate (best effort). [R5] watch moves to `verify` only when viewJob says "verifying" = FRESH claim AND lane quiet (no live run, empty inbox) (F5).
 *                verify: read files OUTSIDE any commit; then ONE DECISION COMMIT (F1,F5,F6):
 *                   guard (tx.doc LiveDoc/InboxDoc quiet, no Down entry after the claim) -> else discard verdict, back to watch, nothing written;
 *                   appendEntry(lane, gw.verify{claim, pass}); pass => freeze(lane) + checkpoint announce; fail => checkpoint watch.
 *                Durable rejects this commit if the job carries an abort mark => cancel_job and done cannot both win.
 *                announce: WAKE the Lead with the VERIFIED result (requestId done:<job>), then commit terminal completed. [R5] The Lead says "done" first, then gives the result. Raw result = gw.claim entry + outputs files.
 *                fail => WAKE verify_failed (from the gw.verify entry); the Lead decides. No auto retry.
 *  (9) cancel a job  Lead tool cancel_job{key}: harness.abortTask(job); then h.waitForTask(job) and RETURN the real outcome: "cancelled" or "too late: completed (result already sent to you)". [R5]
 *                Abort handler: phase announce => the verdict stands, finish the announce, terminal COMPLETED; any other phase => freeze(lane), terminal ABORTED. A cancelled job reports nothing to the Lead (the tool result is the report).
 *  (10) kill -9  start(): open -> ensureEgress -> resume(). Jobs resume from checkpoints; announce is idempotent by requestId; a cancelled job runs only its abort handler. One notice `recovered` per boot if any job was live.
 *  NOT in 1st [R5]: /cancel (root.abort of the Lead). No design step calls Conversation.abort on the Lead; F2/F3 do not arise. If it returns, it needs its own design (wake reports must not be Lead submissions it can withdraw).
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
  | { kind: "gw.verify"; data: { claim: EntryId; results: readonly SignalResult[]; pass: boolean; at: number } }   // [R5] written ONLY by the decision commit; pass:true is the verdict "done" (the commit also freezes the lane)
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
  startedAt?: number; lastActivityAt?: number; result?: { summary: string; outputs: readonly string[]; claim: EntryId };   // [R5] result points at the raw claim entry
};

/** Incremental fold over typed lane entries. A CACHE: dropping it and refolding from entry 0 gives the identical view (the pull path always does). Bounded: open asks + last N progress. */
export type LaneFold = { cursor: EntryId | null; /* opaque, bounded */ readonly _: unique symbol };
export declare function foldLane(prev: LaneFold | undefined, entries: readonly LaneEntry[]): LaneFold;

/** Everything viewJob may look at. Built by facts.ts. `live`: Durable docs["pi.live"].run defined (unknown if the lane cannot be read). */
export type JobFacts = {
  job: { id: JobId; key: JobKey; group?: string; origin: Origin; startedAt?: number; outcome?: "completed" | "failed" | "aborted"; abortRequested: boolean; parked: boolean };
  fold: LaneFold;
  /** [R5] busy = live run OR non-empty inbox (a queued revise/answer counts). "unknown" if the lane cannot be read. One definition, shared by watch and the decision-commit guard (laneQuietTx). */
  busy: "yes" | "no" | "unknown"; queued: JobView["queued"]; subagents: JobView["subagents"];
};
/** Rules, in priority order [R5: "fresh claim", "busy"; F6/F7 fixed]:
 *   DEFINITIONS  Down = gw.handoff | gw.revise | gw.answer.  A claim is FRESH iff no Down entry is newer than it (a revise/answer after a claim makes the claim STALE: it is ignored, never verified).
 *   cancelled : outcome aborted OR abortRequested (absorbing).   failed: outcome failed.   done: outcome completed OR a passing gw.verify for the FRESH claim (the decision commit wrote it; announce may be pending).
 *   parked -> blocked(parked) | busy unknown -> cannot_verify | open BLOCKING ask -> blocked(needs_answer) (R1: from the entry)
 *   | fresh claim verified-fail -> not_done | fresh claim unverified: busy ? running (claim_done + still working: NOT verifiable) : verifying
 *   | open non-blocking ask -> awaiting_answer | lane error settled for last Down submission -> blocked(lane_error) (UNVERIFIED)
 *   | !busy && no fresh claim -> blocked(lane_idle_no_claim)   [F7: "no FRESH claim", not "no claim anywhere"]   | else running.
 *  Keyed by `call`, never by transcript position (R6). Proven: proofs/f6.ts, f7.ts. */
export declare function viewJob(f: JobFacts): JobView;

/* ====================================================================================================
 * 3. report.ts : the single owner of Lead write policy
 * ==================================================================================================== */

/** Every reason the gateway ever writes into the Lead. ONE list; the table below is checked exhaustively (Record<ReportKind,...>), so adding a kind without a policy fails the build. */
export type ReportKind =
  | "handoff" | "state" | "cancelled"                                      // operator history only. [R5] cancelled: cancel_job's own tool result is the report
  | "ask" | "blocked" | "verify_failed" | "failed" | "done"                // WAKE: the Lead must decide, answer, or SAY something. [R5] done = wake with the verified result
  | "progress" | "silence" | "recovered";                                  // INFORM: Lead model sees it at its next boundary; user gets a template notice
export type Delivery = "operator" | "inform" | "wake";
export const REPORT_POLICY: Record<ReportKind, { delivery: Delivery; notice: boolean; gated?: "inform" }> = {
  handoff:       { delivery: "operator", notice: false },
  state:         { delivery: "operator", notice: false },                  // state-change history (operator query); not truth
  cancelled:     { delivery: "operator", notice: false },                  // [R5] the Lead already got "cancelled" from the cancel_job tool result
  ask:           { delivery: "wake",     notice: false },                  // the Lead's answer/question IS the user-facing message
  blocked:       { delivery: "wake",     notice: false },
  verify_failed: { delivery: "wake",     notice: false },
  failed:        { delivery: "wake",     notice: false },
  done:          { delivery: "wake",     notice: false },                  // [R5] "tell first, then the result" is the Lead's job; payload = verified summary + output paths + claim entry id
  progress:      { delivery: "inform",   notice: true, gated: "inform" },  // <= 1 per informEveryMs per job, shared with silence. Mechanical => template is fine
  silence:       { delivery: "inform",   notice: true, gated: "inform" },
  recovered:     { delivery: "inform",   notice: true },
};
// [R5] `result` kind deleted (merged into the done wake). done is NOT emitted by planReports: only the job's announce step / abort handler emits it (the commit order matters, see job.ts).
/* `notice` is the ONLY flag egress reads for gateway reports. Wake rows have notice:false because the Lead's own answer is the user message. */
/** Realisation: operator = submit write {kind,data} (appended at once, model blind); inform = submit write {kind,data,model} (placed at next boundary, no run);
 *  wake = submit input {whenBusy:"followUp", entry}. requestId is ALWAYS derived from the Durable record that caused it (done:<jobId>, ask:<entryId>, ver:<entryId>), so a replay is a no-op. A wake carries {thread: origin.thread, req} in entry.data so egress can route the Lead's answer. */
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
/** [R5] The SAME definition of "busy" read INSIDE a commit (tx.doc(LiveDoc, lane).run, tx.doc(InboxDoc, lane).items) plus "any Down entry after `claim`" (tx.scanEntries minEntryId, filter id > claim).
 *  Used only by the decision commit. One module owns both readers so the outside view and the inside guard cannot drift. PROVEN readable in a commit: proofs/f5.ts, f6.ts. */
export declare function laneQuietTx(tx: unknown, lane: ConversationId, claim: EntryId): Promise<{ quiet: boolean; why?: "live" | "queued" | "down_after_claim" }>;

/** Deterministic. Never the Lead model. `env` confines every read to <workspace>/<key>/ (realpath-checked). Core: file kinds. Unknown kind: ok:false, "no checker for kind X". */
export type SignalEnv = { dir: string; readText(rel: string): Promise<string>; exists(rel: string): Promise<boolean>; signal: AbortSignal;
  /** [GRAFT r4c1, judge E6] process execution goes through Durable's ExecutionEnv (cwd = job dir, argv, no shell, timeout); output bounded with chord/output.
   *  Core never calls it; only checker plugins (e.g. commandSignal with a host-set argv[0] allowlist). Not a sandbox. */
  exec(argv: readonly string[], opts?: { timeoutMs?: number }): Promise<{ code: number; stdout: string; stderr: string }> };
export declare function verify(signals: readonly DoneSignal[], checkers: ReadonlyMap<string, SignalChecker>, env: SignalEnv): Promise<SignalResult[]>;

/** Lane contract = transcript vocabulary. These two functions are the only places that know HOW Down entries travel and HOW a lane is born. */
export declare function openLane(tx: unknown, job: { id: JobId; key: JobKey; brief: Brief }, plugins: readonly GatewayPlugin[], cfg: { model: unknown; workspace: string }): Promise<ConversationId>;
export declare function deliverDown(lane: unknown, e: Extract<LaneEntry, { kind: "gw.handoff" | "gw.revise" | "gw.answer" }>, requestId: string, ctx: Context): Promise<void>;   // input submission, whenBusy steer, entry = e
/** [R5] renamed tombstone -> freeze. configure(lane,{model:null}) stops NEW requests only (an in-flight lane tool still executes, t4), so freeze is legal only (a) in the decision commit AFTER laneQuietTx,
 *  or (b) in the abort handler (Durable already aborted the owned lane run bottom-up before the handler runs). No other caller; finish never races a running lane. */
export declare function freeze(tx: unknown, lane: ConversationId): Promise<void>;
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
  | { step: "announce"; lane: ConversationId; claim: EntryId };      // [R5] replaces `finish`. Entered ONLY by a passing decision commit. "The verdict is done" is durable here.
/**
 *  setup    commit[ lane = scanConversations({ownerTaskId}) ?? openLane(...) ]                                   -> handoff            (idempotent by owner scan)
 *  handoff  deliverDown(lane, gw.handoff, "job:<id>")  ;  commit -> watch(resume: undefined)                       (idempotent by requestId)
 *  watch    {facts,news} = readJob(resume) ; v = viewJob(facts)
 *             if v.state == "verifying" (FRESH claim + lane quiet)                                               -> commit -> verify     [R5: was "any claim with no later verify"; F5,F6]
 *             {reports, memo} = planReports(v, news, now, memo) ; for r of reports: port.report(r)              (each idempotent; never emits done)
 *             commit({status:"sleeping", until: now + pollMs, checkpoint: watch{resume: facts.fold, memo}})     (R3; the abort mark rejects this commit)
 *  verify   results = verify(brief.done)                         (outside any commit; the lane may wake again meanwhile; that is what the guard is for)
 *           DECISION COMMIT  rt.commit(tx => {                                                                      [R5: F1,F5,F6]
 *               q = laneQuietTx(tx, lane, claim); if (!q.quiet) return watch;           // stale: discard the verdict, write nothing
 *               tx.appendEntry(lane, gw.verify{claim, results, pass});
 *               if (!pass) return watch;                                                 // WAKE verify_failed is produced by planReports from the entry
 *               freeze(tx, lane);  return announce{lane, claim} })
 *           A run-invocation commit is REJECTED when the task has an abort mark: cancel before this commit => the job ends aborted and the Lead was told nothing.
 *  announce port.report(done{verified summary, outputs, claim entry id, origin thread})  as WAKE, requestId done:<job>  ;  commit[ terminal completed ]    (replay-safe; Lead tells the user)
 *  abort    (handler; owned lane run already aborted bottom-up by Durable)
 *             checkpoint.step == "announce" ? { port.report(done) ; commit[ terminal completed ] }               // verdict stands; cancel_job's tool result says "too late: completed"
 *                                           : { commit[ freeze(lane) ; terminal aborted ] }                      // nothing was announced; operator `cancelled` entry only
 *  Task-level code failure -> Durable outcome failed; onReport(task_failed|task_parked) -> gateway sends WAKE failed/blocked(parked).
 *  Invariant (tested): a job's Lead-visible history is EITHER [... done-wake] with outcome completed, OR [...] with outcome aborted and NO done-wake. Never both.
 */
export declare const JobTask: unknown;

/* ====================================================================================================
 * 6. lead.ts : the Lead extension (root conversation; explicit extension array; NO work tools)
 * ==================================================================================================== */
/** Tools (names fixed by the user decision):
 *   hand_off{title, goal, context, constraints[], output, done: NonEmpty<DoneSignal>, group?}   -> described above (2)
 *   revise_job{key, patch, note?}      pre-check not terminal/marked; deliverDown(gw.revise, requestId rev:<callId>); [R5] submission settles unanswered(no_model) => tool returns "refused: job finished" (honest, not "accepted")
 *   answer_question{text, ask?}        resolveAsk(open asks, hint) ; deliverDown(gw.answer, requestId ans:<ask>)
 *   cancel_job{key}                    [R5] abortTask(job) then waitForTask(job): returns "cancelled" | "too late: completed, result is on its way" (the REAL outcome, never "cancelling")
 *   job_status{key?}                   readJob(no resume) + viewJob: THE source for any status claim (pull)
 *  Section gw.rules: never invent facts, ask; no external actions; call job_status before claiming status; queued != applied; `done` signals are mandatory (propose, confirm if unclear);
 *  on verify_failed read results then revise_job or ask the user. [R5] On a JOB_DONE wake: say it is done in ONE short sentence FIRST, then give the result (verbatim facts from the wake, point to output paths for raw files); never invent beyond it. */
export type AskResolution = { ask: EntryId } | "ambiguous" | "none";
export declare function resolveAsk(open: readonly Ask[], hint: string | undefined): AskResolution;   // DEFERRED seam: default = the single open ask

/* ====================================================================================================
 * 6b. roles.ts [R5]: Lead and Lane are ROLE DEFINITIONS mapped onto Durable's per-conversation agent (pi.agent)
 * ==================================================================================================== */
/** A role = what Durable already stores per conversation. No new state. Skills / SOUL.md / memory: DEFERRED, seam = `instructions` (rendered as the last section; a file path is read by a section, so it survives compaction). */
export type RoleDef = { model?: { provider: string; modelId: string }; instructions?: readonly string[]; extensions?: readonly Extension[]; cwd?: string };
/** Core invariants, enforced by roles.ts, not by caller discipline: result.extensions ALWAYS = fixed list; the host's RoleDef can only ADD instructions/model, never extensions of the other role.
 *   LEAD: extensions = [gw.lead] exactly (5 tools, no work tools; plugin lane tools never reach it).     model defaults to GatewayOptions.model.
 *   LANE: extensions = [gw.lane (ask, progress, claim_done), ...plugin lane extensions]; cwd = <workspace>/<key>; an explicit model is ALWAYS set (R2).  gw.lane cannot be removed. */
export declare function leadAgent(o: GatewayOptions, extra?: RoleDef): AgentChange;
export declare function laneAgent(o: GatewayOptions, job: { key: JobKey }, plugins: readonly GatewayPlugin[], extra?: RoleDef): AgentChange;
type AgentChange = unknown;   // = pi-durable AgentChange (not re-exported)

/* ====================================================================================================
 * 7. plugin.ts (PUBLIC, types only) + gateway.ts
 * ==================================================================================================== */

export type InboundMessage = { id: string; thread?: string; text: string; from?: string; at: number };
export type Outbound = { id: string; to?: string; text: string; job?: JobKey /* [R5 2nd-app seam: attachments?: readonly string[] job output paths; not built] */ };
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }
export interface Surface {
  readonly name: string;
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;   // at-least-once; dedupe on out.id
}
export interface PluginApi { jobs(): Promise<readonly JobView[]>; job(key: JobKey): Promise<JobView | undefined> }   // read-only
export type Command = { name: string; run(args: string, api: PluginApi, m: InboundMessage): Promise<string> };        // template reply; bypasses the Lead model. Core ships NO command ([R5] /cancel is deferred); a name collision between plugins throws at start().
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
/** [R5] Discord bot surface = a plugin, no core change. Built on agent-messenger DiscordBotClient + DiscordBotListener, reusing ~/.dori/discord-inbound.ts patterns:
 *   inbound  listener "message_create": ignore bots; accept only author == ownerId, guild == guildId, channel == channelId OR a thread whose parent_id == channelId (cache per channel).
 *            thread := message.channel_id. After sink.receive() RESOLVES (= Durable admitted the input by requestId in:discord:<messageId>) add the 👀 ack reaction. So 👀 means "durably received", not "seen".
 *   backfill on "connected": getMessages since max(lastDisconnect-2min, now-6h), filter as above, sink.receive each. NO inbox file (Dori's JSON inbox is a second store): Durable's requestId dedupe makes replay a no-op.
 *   outbound deliver(out): split >2000 chars into ordered chunks (out.id#n), client.sendMessage(thread, chunk); returns "unknown" if the HTTP result was lost (at-least-once; a duplicate Discord message is the accepted worst case).
 *   status: "disconnected" -> sink.status("down"); "connected" after a gap -> "reconnected" (core turns it into an ops event; the user notice is `recovered`).
 *  2nd (iOS app) would need: a subscribe-to-state API on the Surface contract (job views + Lane transcript are already Durable reads: inspect.jobs()), attachments on Outbound, and auth. Not built. */
declare function discordBotSurface(o: { token?: string; ownerId: string; channelId: string; guildId?: string }): GatewayPlugin;
export type Policy = { informEveryMs: number; pollMs: number; maxConcurrentJobs: number; voice?: (r: Report) => string /* OPEN */ };
export type GatewayOptions = { roles?: { lead?: RoleDef; lane?: RoleDef }; storage: Storage; models: unknown; model: { provider: string; modelId: string }; workspace: string; telemetry?: TelemetryContext; plugins: readonly GatewayPlugin[]; policy?: Partial<Policy>; now?: () => number };
export interface Gateway {
  /** Boot (idempotent): validate plugins (1 surface, unique names/kinds/commands) -> registry.install(gw.lead, gw.lane, gw.job, gw.egress, plugin lane extensions) -> Harness.open({registry,
   *  telemetry, onReport, settings:{compaction:{enabled:true}}, now}) -> Lead = root({agent: leadAgent(o)}) -> ensureEgress -> resume() -> recovered report (if any) -> surface.start. */
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly inspect: { jobs(): Promise<readonly JobView[]>; history(key: JobKey): Promise<readonly { at: number; state: JobState; why?: string }[]> /* from operator `state` reports */; graph(): Promise<unknown> };
}
export declare function createGateway(o: GatewayOptions): Gateway;

/** egress.ts: ONE task per Gateway (one surface). checkpoint {cursor}. Pump (outside commit, sleep poll): Lead entries after cursor (order:"ascending" explicit) ->
 *   (a) gw.report with notice:true (progress, silence, recovered) -> Surface.deliver to origin.thread.
 *   (b) [R5, F4] every Lead entry of kind gw.user | gw.report(wake) carries {thread, req}. For each, submissionByRequest(req); if settled "done", group by submission.answer (EntryId).
 *       One answer may serve SEVERAL inputs (steer merges them): deliver it ONCE PER DISTINCT THREAD, Outbound.id = `${answer}@${thread}`. Unanswered inputs deliver nothing here (the Lead was cut; operator log).
 *       The done wake is just such an input (thread = job origin): "tell first, then the result" reaches the user through the Lead's answer to it.
 *  then commit(cursor). At-least-once; dedupe on Outbound.id. Emits {type:"msg", dir:"out"} after deliver. PROVEN: proofs/f4.ts (both threads served, distinct ids, re-run = 0 new). */
export declare const EgressTask: unknown;

/* ---- growth (nothing built) ----
 * [R5] Seam kept: the decision commit is the ONE place a verdict is made; 2nd's reliability/verify protocol replaces `verify(...)` inside it. A lead-supervised revise loop reuses revise_job.
 * 2nd: reliability-table verification and retry policy attach at step `verify` + `planReports` (criteria already exist as Brief.done); lead->lane supervision uses the same entries.
 * Bots (3rd): LaneEntry is plain JSON {kind,data}; a RemoteBotLane = plugin with lane.onOpen creating an adapter task that maps Down/Up entries to another bot's Surface; no shared store.
 */

declare const storage: Storage, models: unknown, model: { provider: string; modelId: string }, telemetry: TelemetryContext, token: string, ownerId: string, channelId: string;
declare function discordBotSurface_(o: object): GatewayPlugin; declare function subagent(): GatewayPlugin; declare function commandSignal(o: object): GatewayPlugin;
declare function jobsCommand(): GatewayPlugin; declare function opsLog(o: object): GatewayPlugin;
