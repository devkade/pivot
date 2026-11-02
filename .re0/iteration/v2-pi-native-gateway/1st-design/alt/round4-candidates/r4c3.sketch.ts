/**
 * Gateway 1st milestone, ROUND 4 restructure (candidate r4c3: modules organized by OWNED KNOWLEDGE).
 * Types + signatures only; bodies throw "not implemented". Nothing compiled. Decisions D1-D9 and R1-R7 from /tmp/arch-1st/grounding.md are NOT reopened.
 *
 * SHAPE IN ONE SENTENCE
 *   Four deep modules, each the single owner of one body of knowledge: `job/` (everything about a Job: creation, Lane, vocabulary, phases, verification,
 *   push policy, view, and the Lead's job tools), `lead/` (the one Lead conversation: rules, input, /cancel, and what in its transcript is for users),
 *   `delivery/` (users: Surface, commands, egress), `plugins` (one `Plugin` shape, collected once); `gateway.ts` only wires them.
 *   Job state is a pure view over Durable records; there is no gateway-owned state document.
 *
 * FILE LAYOUT (core = 4 module folders + 3 files; "index.ts" is the ONLY importable file of a folder, enforced by package.json "exports" + a dependency-cruiser test)
 *   src/index.ts          PUBLIC  createGateway, GatewayOptions, Gateway, definePlugin + the types a plugin author needs (re-exported from below)
 *   src/plugin.ts         PUBLIC  Plugin, Surface, Command, SignalChecker, Policy, GatewayEvent         (types only, no runtime)
 *   src/vocab.ts          KERNEL  Lead-visible entry vocabulary (Note, Report, Outbound); ~30 lines; the only type shared by job/, lead/, delivery/
 *   src/job/index.ts      DEEP    createJobs(deps): Jobs                 <- the whole Job module behind ~8 members
 *   src/job/{view,task,lead-tools,lane-tools,lane-durable,verify,push,facts}.ts   PRIVATE
 *   src/lead/index.ts     DEEP    createLead(deps): Lead                 <- {hear, cancelRun, port, outbox, history}
 *   src/lead/{rules,outbox,write}.ts                                      PRIVATE
 *   src/delivery/index.ts DEEP    createDelivery(deps): Delivery         <- {inbound, task, status}
 *   src/delivery/{egress,commands}.ts                                     PRIVATE
 *   src/gateway.ts        PRIVATE composition + boot order (the only file that imports all four folders)
 *   plugins/*             OUTSIDE core: consoleOpsLog, sqliteTelemetry, subagent (lane tool), discordSurface | cliSurface, jobsCommand, commandSignal, externalHarnessLane (future)
 *
 * DEPENDENCY DIRECTION (one way, no cycles)
 *   plugin.ts(types) <- vocab.ts <- job <- lead <- delivery <- gateway
 *   job knows NOTHING about Lead or Surface: it owns the interface `LeadPort` (what it needs to say) and gateway injects lead.port.
 *   lead imports job ONLY for `jobs.leadTools`; delivery imports lead (hear/cancelRun/outbox) and a read-only slice of job (list/get).
 *   Durable types appear in: job/*, lead/*, delivery/egress, and the two advanced seams (LaneDriver, Plugin.leadTools/laneTools Extensions). Nowhere else.
 *
 * DURABLE / CHORD FACTS (README + .d.ts 1.4.0; checked in /tmp/arch-1st/ground)
 *   VERIFIED: Harness.abortTask(id, ctx): "marked"|"terminal"; scanTasks({kind,status,abortRequested,background}); scanConversations({ownerTaskId});
 *   TaskOptions{ownership, background, trace, links, abandonOnRestart} (no idempotency key on createTask => hand_off creates the task INSIDE the tool commit, tx.createTask);
 *   Harness.submissionByRequest(conv, requestId); rt.sleepUntil(until, checkpoint, ctx); settings.compaction{enabled,reserveTokens,keepRecentTokens,backgroundTokens} (auto) + root.compact();
 *   chord: PluginRef = Facet|string|URL; FacetApi = {serve, name, root, registry, signal}; defineFacet(setup,{uses}); host.load(plugins); /output exports OutputBuffer/boundOutput.
 *   VERIFIED-TO-EXIST, NOT USED: Harness.subscribeCommits(listener) (could replace polling; R3/R7 already settle it with sleeps).
 *   UNVERIFIED: whether `durableRegistry(host, Extensions)` (chord guide) is exported by pi-durable 1.4.0; a Lead write via tx.appendEntry mid-run (avoided: all Lead
 *   writes are Lead.submit with deterministic requestIds); onYield memo scope; trace id <-> carrier mapping for GatewayEvent.trace.
 */

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, ConversationView, EntryId, Extension, JsonObject, Storage, TaskId } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/* ====================================================================================================
 * 0. CALLER'S USAGE (the spec; everything below is derived from it)
 * ==================================================================================================== */

/** 0.1 HOST composition. One storage, one process. Plugins are plain objects (O1). The host never sees Durable tasks, entries, or requestIds. */
async function hostMain(): Promise<void> {
  const gateway = createGateway({
    storage, models, model,                          // model is explicit: Durable has no default model (R2)
    telemetry: sqliteTelemetryCtx,
    plugins: [
      discordSurface({ channel }),                   // exactly one Surface (1st); threads = routing keys only
      subagent(),                                    // gives the LANE a `subagent` tool; the Lead never gets it
      commandSignal({ allow: ["grep", "wc"], timeoutMs: 30_000 }),   // O4: command done-signals exist only as a plugin with an allowlist
      jobsCommand(),                                 // `/jobs`: deterministic reply while the Lead is busy
      consoleOpsLog(),
    ],
    policy: { maxConcurrentJobs: Infinity },         // the rest defaults (see Policy)
  });
  await gateway.start();                             // idempotent boot; resumes unfinished jobs
  process.once("SIGTERM", () => void gateway.stop());
}

/** 0.2 PLUGIN AUTHOR A: a new Surface (e.g. Discord). Imports only from "gateway" (src/index.ts). No Tx, no Harness, no job writes, no Lead writes. */
export function discordSurfaceSketch(o: { channel: string }) {
  return definePlugin({
    name: "discord",
    surface: {
      name: "discord",
      async start(sink, signal) {
        // gateway.on("message", m => sink.receive({ id: m.id, thread: m.threadId, text: m.content, at: Date.now() }))   // idempotent by id
        // sink.status("up") ; on disconnect sink.status("down") ; on reconnect sink.status("reconnected")
        throw new Error("not implemented");
      },
      async deliver(out, signal) { /* post out.text to out.to (thread); out.id is stable across retries => dedupe on it */ return "delivered"; },
    },
  });
}

/** 0.3 PLUGIN AUTHOR B: a SignalChecker (new done-signal kind). The checker is the ONLY code that decides this kind of signal; it never throws for "not satisfied". */
export function rowCountChecker(): Plugin {
  return definePlugin({
    name: "row-count",
    checkers: [{
      kind: "csvRows",
      async check(signal, env): Promise<SignalResult> {
        // signal = {kind:"csvRows", path, min}; env.resolve(path) confines to env.root (realpath inside root, else throws RejectedPath -> ok:false)
        // read with env.readText(path, {maxBytes}); count lines; return {signal, ok: n >= min, observed: `${n} rows`}
        throw new Error("not implemented");
      },
    }],
  });
}

/** 0.4 END-TO-END WALK. Each step names the Durable object written and which module owns it.
 *  (1) chat        Surface.receive(m) -> delivery.inbound -> not a command -> lead.hear(m): Lead.submit({input, whenBusy:"steer", requestId:`in:${surface}:${m.id}`, entry gw.user{surface,thread}}).
 *  (2) hand_off    Lead model calls hand_off{title, goal, constraints, output, done[], background, group?}. [job/lead-tools] in the tool's commit:
 *                  tx.createTask(gw.job, {key, brief, origin, group}, {ownership: conversation(Lead), background:true}) + Lead kind/data entry gw.note{handoff, operator-only}.
 *                  Missing/unclear done signals => the Lead (rule in lead/rules) asks the user first. Several hand_off calls in one run = fan-out, optional `group` label.
 *  (3) job.setup   [job/task] commit: lane = createConversation(owner=job task) + configure(model explicit, extensions=[gw.lane, ...plugin.laneTools]) -> step "handoff".
 *  (4) job.handoff lane.submit({input: brief+background, entry gw.handoff, requestId `job:${id}`}) -> checkpoint step "watch". Lane runs in the BACKGROUND of the Lead.
 *  (5) chat        Lead answers other messages at once (R5: steer in a tool round joins that run).
 *  (6) watch       every pollMs: facts = readFacts (outside commits, lane entries AFTER cursor only, R7); v = viewJob(facts); push per the table in section 3; then
 *                  rt.commit(sleeping until now+pollMs, checkpoint{cursor, announced...}) (R3: never wait in memory).
 *  (7) ask         lane tool ask{text, blocking} -> gw.ask entry (+ best-effort terminate). blocking => view.status = blocked(needs_answer) by the OPEN ENTRY (R1).
 *                  push: wake. Lead answer_question -> job.answer(...) -> lane.submit(gw.answer, steer, requestId `ans:${ask}`).
 *  (8) claim       lane tool claim_done -> gw.claim. watch: verify(brief.done) (deterministic, outside a commit) -> lane entry gw.verify.
 *                  pass: Lead inform note{done} THEN inform result, then ONE commit [tombstone lane (R2), terminal completed]  => user hears "done" first, then result.
 *                  fail: Lead WAKE report{verify_failed, results}; Lead model decides revise_job or ask the user. NO automatic retry. Job stays open (not_done).
 *  (9) /cancel     delivery.inbound sees "/cancel" -> lead.cancelRun(): root.abort() (R4) + reply listing withdrawn inputs. Jobs untouched. No model call.
 *  (10) cancel job Lead model calls cancel_job{key} -> abortTask(job); bottom-up (subagents, lane runs), then the job's abort handler informs the Lead and tombstones the lane.
 *  (11) kill -9    gateway.start(): open Harness -> resume(). Jobs wake from checkpoint; abort-marked jobs run only their handler; delivery's egress resumes from its cursor.
 *                  lead.port gets ONE `recovered` note per boot if any job is live; the user hears it (visible).
 */

/* ====================================================================================================
 * 1. vocab.ts (KERNEL): Lead-visible entries. Written by lead/write.ts only; produced by job/push.ts; read by lead/outbox.ts only.
 * ==================================================================================================== */

export type JobKey = string;                          // unique among live jobs; minted from title+date; what the Lead, commands and users say
export type Origin = { surface: string; thread?: string; inbound?: string };
export type NoteKind = "handoff" | "progress" | "ask" | "blocked" | "unblocked" | "verify_failed" | "done" | "failed" | "cancelled"
  | "silence" | "recovered" | "lead_cancelled";

/** What job/ asks the Lead to be told. The Lead module decides HOW (entry kind, wake vs inform) from `urgency`; job/push.ts decides urgency (one table). */
export type Note = {
  kind: NoteKind; text: string;
  job?: { id: TaskId; key: JobKey };
  urgency: "wake" | "inform" | "operator";           // wake = input(followUp); inform = model-visible write; operator = kind/data-only write
  to?: Origin;                                       // present => egress delivers it to the user (a user notice)
  detail?: JsonObject;                               // e.g. verify results, asked question; for the Lead model and operator history
  id: string;                                        // deterministic, becomes the Lead requestId => retries dedupe
};
export type Outbound = { id: string; to?: string; text: string; job?: JobKey };   // id = EntryId string: stable across retries

/* ====================================================================================================
 * 2. job/index.ts (DEEP): the Job module. Public to gateway/lead/delivery = Jobs. Everything else in job/ is private.
 *    Owns: Brief + DoneSignal, lane vocabulary (gw.handoff|revise|answer|ask|progress|claim|verify), the gw.job task, gw.lane tools, verify, push policy,
 *    viewJob, tombstone, requestId rules, the five Lead job tools. Nothing else may write or interpret these.
 * ==================================================================================================== */

export type DoneSignal =                              // evidence: Dori lanes used file (156) and command stdout (9)
  | { kind: "file"; path: string; check: "exists" | "nonempty" | { linesMatching: string; min: number } }
  | { kind: string; [k: string]: unknown };           // plugin kinds
export type Brief = { title: string; goal: string; background: string /* authored by the Lead (O3) */; constraints: readonly string[]; output: string; done: readonly DoneSignal[] };
export type SignalResult = { signal: DoneSignal; ok: boolean; observed: string };   // observed = what was read, so the Lead can judge a fix

/** Derived, never stored. THE single owner of every state word. (Task STEP in 2.3 is a different, private thing.) */
export type Status = "running" | "awaiting_answer" | "blocked" | "verifying" | "not_done" | "cannot_verify" | "done" | "failed" | "cancelled";
export type JobView = {
  id: TaskId; key: JobKey; group?: string; origin: Origin;
  status: Status;
  why?: "needs_answer" | "parked" | "lane_idle_no_claim" | "lane_lost" | "lane_unknown";
  brief: Brief;                                       // effective brief: handoff folded with placed revisions
  asks: readonly { id: EntryId; text: string; blocking: boolean; state: "open" | "answered" | "moot" }[];
  progress: readonly { note: string; at: number }[];  // last few, newest last; free text, no percentage
  subagents: readonly { conversation: ConversationId; lastActivityAt?: number }[];
  lastVerify?: { pass: boolean; results: readonly SignalResult[]; at: number };
  queued: readonly { kind: "revise" | "answer" }[];   // from pi.inbox: received, not yet applied
  startedAt?: number; lastActivityAt?: number; result?: { text: string };
};

/** What the job module needs from the Lead. Defined HERE (consumer owns the port); lead.port implements it. One method. */
export interface LeadPort { tell(note: Note, ctx: Context): Promise<void> }   // idempotent by note.id

export type JobsDeps = {
  harness: () => unknown /* Harness, available after open */; lead: LeadPort; lane: LaneDriver;
  checkers: ReadonlyMap<string, SignalChecker>; laneTools: readonly Extension[]; policy: Policy; root: string /* done-signal cwd/confinement root */;
  now: () => number; emit: (e: GatewayEvent) => void;
};
export interface Jobs {
  /** The five Lead tools as ONE Durable extension (hand_off, revise_job, answer_question, cancel_job, job_status). They are the only way jobs are created/changed. */
  readonly leadTools: Extension;
  /** Registry contributions: task kind `gw.job`, extension `gw.lane`. gateway installs them; nothing else needs to know their names. */
  readonly registrations: { tasks: readonly unknown[]; extensions: readonly Extension[] };
  /** Pull: computed from Durable on demand. Same code path as the job_status tool (no second view). */
  list(): Promise<readonly JobView[]>;
  get(key: JobKey): Promise<JobView | undefined>;
  /** True if any job is non-terminal (drives the one-per-boot `recovered` note). */
  anyLive(): Promise<boolean>;
}
export declare function createJobs(d: JobsDeps): Jobs;

/* ---- 2.1 job/view.ts : pure, table-tested (R1) ---- */
export type JobFacts = {
  record: unknown;                                    // TaskRecord: outcome|abortRequested, startedAt, input
  lane: ConversationView;                             // typed gw.* entries, pi.live, pi.inbox
  parked: boolean;                                    // restart_limit in scope
  laneBusy: "yes" | "no" | "unknown";                 // LaneDriver.busy
  subagents: JobView["subagents"];
};
/** life: aborted|abortRequested -> cancelled (absorbing); failed -> failed; completed -> done.
 *  open: parked -> blocked(parked) ; laneBusy unknown -> cannot_verify ; OPEN blocking ask entry -> blocked(needs_answer) (R1) ; claim without later verify -> verifying ;
 *        last verify failed and no later lane activity -> not_done ; open non-blocking ask -> awaiting_answer ; idle, no ask, no claim -> blocked(lane_idle_no_claim) ; else running.
 *  Asks/claims are keyed by tool `call` id (R6: transcript order = commit order, not call order). */
export declare function viewJob(f: JobFacts): JobView;

/* ---- 2.2 job/lane-durable.ts + the D5 seam ---- */
export type LaneCaps = { readonly idempotentDelivery: boolean; readonly execution: "durable" | "external" };
/** ADVANCED seam (Durable-aware on purpose). Default: durableLane({model}). An external-harness lane is a plugin contributing `lane: LaneDriver`; at most one lane per gateway.
 *  It reports through `LaneReport` (methods, so the gw.* vocabulary stays private) and receives Down messages through `onDown`. */
export interface LaneDriver {
  readonly name: string; readonly caps: LaneCaps;
  setup(scope: AtomicScope, job: { id: TaskId; key: JobKey; brief: Brief }): Promise<ConversationId>;   // in the job's setup commit
  busy(view: ConversationView): "yes" | "no" | "unknown";             // durable: pi.live.run !== undefined ; external: latest reported status
  /** External only: a Durable task owned by the job polls the harness and calls these (appends gw.* entries to the lane transcript). */
  attach?(report: LaneReport): void;
}
export interface LaneReport { ask(text: string, blocking: boolean, call: string): void; progress(note: string, call: string): void; claim(summary: string, outputs: readonly string[], call: string): void; status(s: "working" | "idle" | "lost" | "unknown"): void }
declare const scopeBrand: unique symbol;
export type AtomicScope = { readonly [scopeBrand]: true };           // opaque commit handle; contents private to job/
export declare function durableLane(o: { model: { provider: string; modelId: string }; extensions?: () => readonly Extension[] }): LaneDriver;
/** Lane tools (extension gw.lane, explicit array, no host defaults): ask{text, blocking}, progress{note}, claim_done{summary, outputs}.
 *  They append kind/data entries to the lane transcript ONLY (R6 verified: no model-context pollution). Subagents (plugin tool) are owned by the lane tool task
 *  (foreground), created with extensions.remove [subagent, gw.lane]: they cannot recurse or write gw.* entries. */

/* ---- 2.3 job/task.ts : the phase machine of task `gw.job` ---- */
type Step =
  | { step: "setup" }
  | { step: "handoff"; lane: ConversationId }
  | { step: "watch"; lane: ConversationId; cursor: EntryId | null; announced: Status | null; lastProgressAt: number; lastActivityAt: number };
/**  setup    : commit [lane = scanConversations({ownerTaskId}) ?? createConversation(owner=job) ; configure(lane, model, extensions)]              -> handoff
 *   handoff  : lane.submit(gw.handoff, requestId `job:${id}`) (dedupe makes rerun a no-op)                                                       -> watch
 *   watch    : loop body, each pass is ONE phase run:
 *                facts = readFacts(...) ; v = viewJob(facts) ; news = lane entries after cursor
 *                if claim has no verify  -> results = verify(...) ; commit appendEntry(lane, gw.verify)
 *                if verify pass          -> tell(done) ; tell(result) ; commit [tombstone lane ; terminal completed]                     (order = delivery order)
 *                else                    -> for each news/transition: tell(pushPolicy(...)) ; commit {cursor, announced, lastProgressAt} ; sleepUntil(now+pollMs)
 *   abort    : (handler, runs after owned work is gone) tell(cancelled) ; commit [tombstone lane ; terminal aborted]
 *   Any run commit after the abort mark is rejected by Durable => a cancelled job cannot push, verify or complete. Failure path: unhandled error -> failed + tell(failed) (wake).
 *   Crash between tell() and the checkpoint commit: rerun repeats tell() with the SAME note.id => deduped (exp3). */
export declare const GW_JOB: unknown;

/* ---- 2.4 job/push.ts : THE push policy table (section 3 of the rationale mirrors it) ---- */
export type PushRule = { urgency: Note["urgency"]; userNotice: boolean; coalesce?: "perJobPerProgressInterval" };
export declare const PUSH: Readonly<Record<NoteKind, PushRule>>;
export declare function planPush(prev: Status | null, v: JobView, news: readonly unknown[], state: { lastProgressAt: number; lastActivityAt: number }, p: Policy, now: number): readonly Note[];

/* ---- 2.5 job/verify.ts : deterministic checker (O4) ---- */
export type CheckEnv = { root: string; resolve(p: string): string /* throws RejectedPath outside root */; readText(p: string, o: { maxBytes: number }): Promise<string>; signal: AbortSignal };
export type SignalChecker = { readonly kind: string; check(signal: DoneSignal, env: CheckEnv): Promise<SignalResult> };
/** Core knows `file` only. Unknown kind, checker throw, or timeout => ok:false with a reason in `observed` (fails closed). Runs in the job task OUTSIDE commits. No shell in core. */
export declare function verify(signals: readonly DoneSignal[], checkers: ReadonlyMap<string, SignalChecker>, root: string, signal: AbortSignal): Promise<SignalResult[]>;

/* ---- 2.6 job/lead-tools.ts : the Lead's job tools (private; exposed as Jobs.leadTools) ----
 *  hand_off{title, goal, background, constraints[], output, done[], group?}  commit: tx.createTask(gw.job) + operator note. Rejects only at maxConcurrentJobs. Key minted here.
 *  revise_job{key, patch, note?}   pre-check not terminal/marked ; lane.submit(gw.revise, steer, requestId `rev:${callId}`) ; post-check marked -> submission.abort()
 *  answer_question{text, ask?}     resolveAsk (deferred seam; default = the single open ask else "ambiguous" -> tool result asks the Lead to pick) ; lane.submit(gw.answer, steer, `ans:${ask}`)
 *  cancel_job{key}                 abortTask(job) ; returns "cancelling" (the user hears "cancelled" from the abort handler, when true)
 *  job_status{key?}                list()/get() : the ONLY source for any status claim (pull). */
export type AskResolution = { ask: EntryId } | "ambiguous" | "none";

/* ====================================================================================================
 * 3. LEAD WRITE POLICY (job/push.ts PUSH table; lead/write.ts turns urgency into a Durable write)
 *
 *  note kind      urgency   Lead write                                              user notice  coalescing / requestId
 *  ask            wake      submit input, whenBusy followUp, entry gw.report        yes          `ask:${askEntry}`
 *  blocked        wake      same                                                    yes          `blk:${id}:${reason}:${n}` (n = transition count)
 *  verify_failed  wake      same, detail = SignalResult[]                           yes          `ver:${claimEntry}`
 *  failed         wake      same                                                    yes          `fail:${id}`
 *  progress       inform    write with model, entry gw.note                         yes          <= 1 per progressCoalesceMs per job; `rep:${id}:${laneEntry}`
 *  unblocked      inform    same                                                    yes          `unb:${id}:${n}`
 *  silence        inform    same (no lane activity for silenceAfterMs)              yes          one per silence episode `sil:${id}:${lastActivity}`  (OPEN: wake?)
 *  done           inform    write(note) THEN write(result)                          yes (2)      `done:${id}`, `res:${id}` ; tell-first order
 *  cancelled      inform    write                                                   yes          `cxl:${id}`
 *  recovered      inform    write, once per boot if any job live                    yes          `rec:${bootId}`
 *  lead_cancelled operator  kind/data-only write (withdrawn ids)                    reply only   `lc:${inbound}`
 *  handoff        operator  kind/data-only write                                    no           `ho:${callId}`
 *  verify pass    operator  kind/data-only write (results)                          no           `vok:${claimEntry}`
 *  Rules: the job task is the ONLY caller of LeadPort.tell for job events; every write is Lead.submit (never mid-run appendEntry); all ids deterministic.
 * ==================================================================================================== */

/* ====================================================================================================
 * 4. lead/index.ts (DEEP): the one Lead conversation.
 *    Owns: Lead agent config (model, explicit extension array = [jobs.leadTools, ...plugin.leadTools]; no work tools, no subagent), section gw.rules,
 *    input submit rules, /cancel mechanics, how Notes become Durable writes, what in its transcript is for users, history reads, compaction settings (O2).
 * ==================================================================================================== */
export type LeadDeps = { harness: () => unknown; jobsTools: Extension; extra: readonly Extension[]; model: { provider: string; modelId: string }; policy: Policy; now: () => number; emit: (e: GatewayEvent) => void };
export interface Lead {
  /** Deliver a user message. submit(input, whenBusy:"steer", requestId `in:${surface}:${m.id}`, entry gw.user{surface,thread}) under span gw.inbound. Idempotent. */
  hear(m: InboundMessage, ctx: Context): Promise<void>;
  /** /cancel: root.abort() (current Lead run only; background jobs untouched, R4). Returns the withdrawn queued input ids, also written as an operator note. */
  cancelRun(ctx: Context): Promise<{ withdrawn: readonly string[] }>;
  /** Implements job's LeadPort: Note -> write per urgency (table in section 3). */
  readonly port: LeadPort;
  /** Everything the Lead transcript wants to tell users after `cursor`: visible notes/results and the assistant answer that is the `answer` EntryId of a settled gw.user
   *  submission (exact, no "final text" guess). Delivery never parses entries. At-least-once; Outbound.id = EntryId. */
  outbox(cursor: EntryId | null, ctx: Context): Promise<{ items: readonly Outbound[]; next: EntryId | null }>;
  /** Operator history of one job (state-change notes) and of the conversation (pull, not truth): read from the Lead transcript. */
  history(key: JobKey, ctx: Context): Promise<readonly Note[]>;
  /** Registrations: extension `gw.lead` (tools + section gw.rules) and the harness settings for compaction (O2). */
  readonly registrations: { extensions: readonly Extension[]; settings: JsonObject };
}
export declare function createLead(d: LeadDeps): Lead;
/** section gw.rules (lead/rules.ts): ask, never invent; no external actions; call job_status before any status claim; "queued" = received, not applied;
 *  a cancel request => cancel_job or ask which job; a delegation needs done signals: propose, confirm if unclear; background = what the lane needs, written by you;
 *  verify_failed: read results, then revise_job with concrete fixes or ask the user. */

/* ====================================================================================================
 * 5. delivery/index.ts (DEEP): everything about users. Owns Surface lifecycle, commands, egress task `gw.egress`.
 * ==================================================================================================== */
export type InboundMessage = { id: string; thread?: string; text: string; from?: string; at: number };
export interface SurfaceSink { receive(m: InboundMessage): Promise<void>; status(s: "up" | "down" | "reconnected", detail?: string): void }
export interface Surface {
  readonly name: string;
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;   // at-least-once; dedupe on out.id
}
/** Commands bypass the Lead model. Core ships exactly one: `/cancel`. The reply is a template string. Read-only view of jobs; no writes. */
export type Command = { name: string; run(args: string, view: { jobs(): Promise<readonly JobView[]>; job(k: JobKey): Promise<JobView | undefined> }, m: InboundMessage): Promise<string> };
export type DeliveryDeps = { harness: () => unknown; lead: Pick<Lead, "hear" | "cancelRun" | "outbox">; jobs: Pick<Jobs, "list" | "get">; surface: Surface; commands: readonly Command[]; policy: Policy; emit: (e: GatewayEvent) => void };
export interface Delivery {
  /** Surface.start(sink) where sink.receive = (command? run+reply : lead.hear). Surface status changes become ops events. */
  start(signal: AbortSignal): Promise<void>;
  readonly registrations: { tasks: readonly unknown[] };         // gw.egress: checkpoint {cursor}; pump = lead.outbox(cursor) -> surface.deliver -> rt.commit(cursor); sleep-poll (R3)
}
export declare function createDelivery(d: DeliveryDeps): Delivery;

/* ====================================================================================================
 * 6. plugin.ts (PUBLIC, types only). ONE shape, plain objects (O1).
 * ==================================================================================================== */
export type Policy = {
  maxConcurrentJobs: number;      // implemented; default Infinity
  pollMs: number;                 // job + egress sleep-poll; = latency floor of any push. default 1000 (R7: 50 jobs @200ms <8% CPU). lane entries read AFTER cursor only
  progressCoalesceMs: number;     // default 15 min (Dori nudge)
  silenceAfterMs: number;         // default 15 min. OPEN
  voice?: (n: Note) => string;    // OPEN (D8): default = templates; a plugin may supply model-voiced text. Applies to user notices only, never to Lead-visible text
};
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "storage.reopen" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; detail?: string }
  | { type: "egress"; at: number; out: string; ok: boolean; ms: number; trace?: string };   // job/note history is READ from Durable (inspect), not duplicated as events
export interface Plugin {
  readonly name: string;
  readonly surface?: Surface;                          // at most one in 1st
  readonly commands?: readonly Command[];
  readonly checkers?: readonly SignalChecker[];        // new done-signal kinds
  readonly laneTools?: readonly Extension[];           // Durable extensions for the LANE (e.g. subagent)
  readonly leadTools?: readonly Extension[];           // for the Lead (rare; the Lead has no work tools by rule)
  readonly lane?: LaneDriver;                          // replaces the default durable lane (external harness); at most one
  readonly policy?: Partial<Policy>;                   // merged in plugin order; host policy wins
  readonly onEvent?: (e: GatewayEvent) => void;
}
/** Identity function: exists so the Plugin type is inferred and so plugins can later be wrapped as chord facets without changing authors. */
export declare function definePlugin(p: Plugin): Plugin;

/* ====================================================================================================
 * 7. gateway.ts / src/index.ts
 * ==================================================================================================== */
export type GatewayOptions = { storage: Storage; models: unknown; model: { provider: string; modelId: string }; plugins: readonly Plugin[]; telemetry?: TelemetryContext; policy?: Partial<Policy>; root?: string; now?: () => number };
export interface Gateway {
  /** Boot (idempotent): 1 collect plugins (reject duplicates: two surfaces/lanes, same checker kind, same command name)  2 createJobs, createLead, createDelivery
   *  3 registry.install(all registrations)  4 Harness.open({registry, telemetry, onReport, settings(Lead.registrations.settings), now}) ; root = Lead conversation (explicit model)
   *  5 resume()  6 if jobs.anyLive(): lead.port.tell(recovered)  7 delivery.start (surface up).  onReport task_parked -> Lead wake note {blocked, parked}; retryTask is operator-only. */
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Read-only operator views. Not business truth beyond what Durable holds. */
  readonly inspect: { jobs(): Promise<readonly JobView[]>; history(key: JobKey): Promise<readonly Note[]>; graph(): Promise<unknown> };
}
export declare function createGateway(o: GatewayOptions): Gateway;

/* ---- growth (nothing built) ----
 * 2nd (verification protocol, D3): attach point = Brief.done is already set BEFORE dispatch by the Lead; "lane done = claim, checker verifies" is already the 1st rule. 2nd adds
 *   reliability-table criteria as new DoneSignal kinds + a policy on `verify_failed` (retry limits) inside job/push.ts and job/task.ts only.
 * Bots (D4, 3rd): Down/Up are private to job/; the bot contract = {handoff, revise, answer, ask, progress, claim} = LaneReport methods + Jobs tool inputs. A RemoteBotLane is
 *   an external LaneDriver whose "harness" is another bot's Surface. Changes then: one LaneDriver plugin + a manifest that chooses plugins; no registry, no shared store.
 */

declare const storage: Storage, models: unknown, model: { provider: string; modelId: string }, sqliteTelemetryCtx: TelemetryContext, channel: string;
declare function discordSurface(o: object): Plugin; declare function subagent(): Plugin; declare function commandSignal(o: object): Plugin;
declare function jobsCommand(): Plugin; declare function consoleOpsLog(): Plugin;
