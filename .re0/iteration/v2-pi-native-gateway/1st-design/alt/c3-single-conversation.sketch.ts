/**
 * Gateway, 1st milestone -- SYNTHESIZED SKETCH (base: arena candidate c3; grafts + cross-judge Durable fixes applied).
 * Shape: ONE conversation, ONE work task kind, state in ONE doc, delivery by a cursor. See ./rationale.md.
 *
 * Corrections applied after cross-checking the 1.4.0 .d.ts (see rationale.md 'Verification'):
 *   - Tx.entry is a READ; writes use tx.appendEntry(conversationId, draft).
 *   - Models is not exported from the pi-durable root (import path UNVERIFIED; typed via a local alias).
 *   - Outside a commit, read the transcript with Conversation.entries(query, limit, cursor, ctx), not Tx.scanEntries; minEntryId is INCLUSIVE, so use the page cursor.
 *   - Do not await rt.ownedTasks()/runtime reads inside a commit callback (may never resolve); read before the commit.
 *   - Doc roots must satisfy JsonObject => use `type`, not `interface`, for WorkDoc/Work/Question.
 *   - traceIn/withTelemetry import from @earendil-works/chord/context.
 *   - Durable submission settle values are "done" | "unanswered" (not "answered").
 *
 * (Original header follows.)
 * Gateway, 1st milestone -- candidate c3
 *
 * Status: design sketch. Bodies throw `not implemented`. Nothing here was compiled against the packages.
 * Verified against the Durable and Chord 1.4.0 package declarations and READMEs: Harness.open/resume/inspect/abortTask/retryTask,
 *   Conversation.submit/commit/context, SubmissionDraft{requestId,whenBusy:"followUp"|"steer"|"reject",entry}, defineDoc(+checkpointWhen),
 *   defineTask/TaskRuntime (commit, memo, models, signal, context(), report), TaskOptions{background,ownership},
 *   Tx.createTask/scanEntries/scanTasks/entry, defineExtension/defineTool(replay:"safe")/section/hook, HarnessOptions{telemetry,onReport,settings.restartLimit},
 *   chord: defineFacet, host.load, defineRegistry, withTelemetry/traceIn, sqlite telemetry. EntryRecord without `model` = display/bookkeeping (not seen by model).
 * Marked UNVERIFIED below: anything with that word.
 *
 * ============================== MODULE MAP (7 files + 2 plugins) ==============================
 *   src/work.ts       THE owner of business state. WorkDoc, Verdict, WorkEvent, pure `reduce`, `commitEvent`. Imports nothing but types.
 *   src/chat.ts       Durable extension "gw.core": 4 tools + the "work" prompt section. The only writer path from chat -> work.ts.
 *   src/run.ts        Durable task "gw.work" (thin step loop) + the WorkKind port (how a kind of work is actually done).
 *   src/reconcile.ts  Boot recovery AND periodic check: one function `reconcile(now)`; derives silence/cannot-verify notices.
 *   src/delivery.ts   Surface port + cursor pump (conversation transcript -> surface, at-least-once, keyed by EntryId).
 *   src/obs.ts        Corr ids, telemetry schema, ops events. No state.
 *   src/gateway.ts    createGateway(): composition. The only file a host imports (plus plugin.ts).
 *   src/plugin.ts     GatewayPlugin + pluginFacet() (Chord facet packaging).
 *   plugins/draft/    WorkKind "draft" (the 1st's one capability).   plugins/cli/ or plugins/telegram/ = a Surface (UNDECIDED).
 *
 * Dependency direction:  gateway -> {chat, run, reconcile, delivery} -> work ;  obs <- everyone ;  plugins -> plugin.ts only.
 * Core knows nothing about "drafts", about any messenger, or about exporters.
 */

import type { Context, JsonValue } from "@earendil-works/chord";
import type { traceIn, withTelemetry } from "@earendil-works/chord/context";   // NOT the chord root               // Context is mandatory in every Durable call
import type { TelemetryContext, TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { Harness, Conversation, Tx, EntryId, TaskId, Extension, EntryDraft } from "@earendil-works/pi-durable";
type Models = unknown;   // UNVERIFIED import path: not exported from the pi-durable root

// ====================================================================================================
// 0. USAGE (the spec; the types below are derived from it)
// ====================================================================================================
//
// 0.1 Host process (the only composition site). ~15 lines.
//
//   import { createGateway } from "./src/gateway.ts";
//   import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
//
//   const gateway = await createGateway({
//     storage: await openNodeSqliteStorage("./gateway.sqlite"),   // the ONLY business-state store
//     models,                                                     // pi-ai Models, host-owned credentials
//     model: { provider: "openai", modelId: "gpt-6-sol" },        // chat model
//     telemetry,                                                  // pi-telemetry TelemetryContext (NOOP if omitted)
//     surface: cliSurface(),                                      // or telegramSurface(...). Nothing else changes.
//     plugins: [new URL("./plugins/draft/index.ts", import.meta.url)],   // Chord facets
//     policy: { silenceMs: 10 * 60_000, checkEveryMs: 60_000 },   // UNDECIDED by requirements -> config, not code
//   });
//   await gateway.start();     // open -> reconcile("boot") -> resume -> surface.open -> flush
//   process.on("SIGTERM", () => gateway.stop());
//   // operator:  await gateway.inspect()  -> { verdict, work, recentEvents }   (read-only, derived)
//
// 0.2 Plugin author (a new capability = a new file; core is not edited).
//
//   // plugins/draft/index.ts
//   import { pluginFacet } from "../../src/plugin.ts";
//   export default pluginFacet({
//     name: "draft",
//     workKinds: [draftKind],            // WorkKind: { kind: "draft", describe, step }   (see src/run.ts)
//     // optional: extension (extra tools/sections/hooks), renderNotice(n) override, opsSink
//   });
//
// 0.3 End-to-end: "hand off a draft, keep chatting, ask a question, cancel/restart", as calls.
//
//   t0  surface -> sink.inbound({id:"m1", text:"...정리해서 초안 만들어줘"})
//         gateway: span gw.inbound (Corr{inputId}) ; chat.submit({type:"input", requestId:"in:cli:m1", whenBusy:"followUp"})
//         chat model calls tool work.start({kind:"draft", brief})
//           tool: conv.commit(tx => commitEvent(tx,{t:"start",...}))        // ONE commit: WorkDoc + gw.event entry + gw.notice("started")
//                                                                           //   + tx.createTask(WorkTask,{workId,runId:1},{background:true})
//         model replies "맡았어요"  -> reply entry is outbound -> pump -> surface.send(key=entryId)
//   t1  user: "근데 점심 뭐 먹지"  -> plain chat turn; the chat run is NOT occupied by the work (task is background). Reply immediately.
//   t2  WorkTask step 3: runner returns {kind:"ask", text:"대상 독자는?", blocking:false, carry}
//         commitEvent ask -> question open, status stays running  => verdict: running + waitingOn[q1]   ("waiting for answer", NOT blocked)
//         notice "질문을 남겼어요: 대상 독자는? (답 없이 계속 진행해요)"  -> pump -> surface
//   t3  step 5: runner returns {kind:"ask", text:"결론 톤?", blocking:true}
//         ONE commit: status -> blocked{on:[q2]}, task returns terminal(blocked)  => verdict: blocked.  Notice with reason. No task is live.
//   t4  user: "독자는 팀장님이고 톤은 간결하게"  -> chat model calls work.answer({qid:"q1",...}) and work.answer({qid:"q2",...})
//         commitEvent answer(q2): no open blocking left -> status running{runId:2} + tx.createTask(WorkTask,{runId:2})  (resume)
//   t5  user: "아 사실 한 쪽짜리로" -> work.revise({text}) -> directive appended (rev+1); running step's result is treated as stale (see reduce)
//   t6  [kill -9 here] restart -> gateway.start(): Harness.open; reconcile("boot") BEFORE resume():
//         status running & live task(runId=2) exists -> leave it (Durable resumes it)      status cancelled & live task -> abortTask
//         writes ONE notice "다시 연결됐어요. 초안 작업은 이어서 진행 중이에요 (마지막 진척: 3단계, 12분 전)". flush() re-sends only entries past the cursor.
//   t7  user: "취소해줘" -> work.cancel({}) -> ONE commit status->cancelled(+notice); AFTER commit abortTask(task). artifacts so far stay (EntryIds).
//         any late step result is rejected by (a) Durable abort mark and (b) reduce guard (runId/status). Reconcile never re-creates a task for cancelled.
//   t8  (alt) no cancel: runner returns {kind:"done", artifact} -> ONE commit: status done, entry gw.artifact, notice "초안이 끝났어요"(first, short),
//         then entry gw.result(body). Pump delivers in EntryId order => "tell first, then result" is an ordering property of the log.

// ====================================================================================================
// src/obs.ts -- correlation + telemetry schema (no state)
// ====================================================================================================

/** Correlation ids. Stamped into: root span attrs, every gw.* entry's data, task input. Durable carries the TRACE (carrier) itself. */
export type Corr = {   // GRAFT(c2): also store submissionId + trace carrier on each transition entry so the operator can join without a trace store
  readonly submissionId?: string;
  readonly inputId?: string;   // `in:<surface>:<messageId>` = the Durable requestId of the inbound submission
  readonly workId?: WorkId;
  readonly runId?: number;     // task segment (increments on resume-after-block)
  readonly taskId?: string;
  readonly entryId?: EntryId;  // set by the delivery pump for gw.deliver spans
};
/** Spans: gw.inbound (root, per message) | gw.reconcile | gw.deliver | gw.lifecycle(events: start/stop/reconnect/recover/error). Durable adds pi.durable.*. */
export declare function corrAttrs(c: Corr): Record<string, string | number>;
/** Operator ops log = telemetry events on gw.lifecycle + Durable onReport -> span event. NOT a store of truth; exporter is the host's choice. */
export declare function opsEvent(t: TelemetryContext, name: "start" | "stop" | "reconnect" | "recover" | "error", attrs: Record<string, string | number>): void;

// ====================================================================================================
// src/work.ts -- SINGLE OWNER of business state
// ====================================================================================================

export type WorkId = string & { readonly __w: unique symbol };
export type QuestionId = string;

export type Question = {
  readonly id: QuestionId;
  readonly text: string;
  /** true: work cannot go on without it. Set once by the asker; drives `blocked`. */
  readonly blocking: boolean;
  readonly status: "open" | "answered" | "withdrawn";
  readonly answer?: string;
  readonly askedAt: number;
};

/**
 * Lifecycle status. Deliberately does NOT contain "waiting for answer": that is a property of `questions`, not a lifecycle state.
 *   running  : a task segment with this runId is expected to be live (reconcile enforces it)
 *   blocked  : cannot proceed; NO task is live; only an `answer` (or cancel) leaves it. `on` are the blocking open questions.
 */
export type WorkStatus =
  | { readonly kind: "running"; readonly runId: number }
  | { readonly kind: "blocked"; readonly on: readonly QuestionId[]; readonly since: number }
  | { readonly kind: "done"; readonly at: number }
  | { readonly kind: "failed"; readonly cause: string; readonly at: number }
  | { readonly kind: "cancelled"; readonly by: "user" | "recovery"; readonly at: number };

export type Work = {
  readonly id: WorkId;
  readonly kind: string;                          // selects a WorkKind (plugin)
  readonly brief: string;                         // contract text the chat model wrote at handoff
  readonly directives: readonly { id: string; text: string; at: number }[];   // direction changes, in order; rev = length. id = tool callId (idempotent)
  readonly contextAt: EntryId;                    // chat transcript position at handoff: background for the runner
  readonly status: WorkStatus;
  readonly questions: readonly Question[];
  readonly carry: JsonValue | null;               // runner-private progress; survives block/resume/restart. Written ONLY by reduce.
  readonly progress: { label: string; at: number } | null;   // last REAL progress (never a percentage)
  readonly artifacts: readonly EntryId[];         // gw.artifact entries; outlive cancellation
  readonly lastNoticeAt: number;                  // throttle input for silence notices
  readonly corr: Corr;                            // inputId of the handoff message
};

/** `gw.work`, conversation-scoped Durable doc. history:"latest" -- history is the gw.event entries, not doc versions. */
export type WorkDoc = { readonly works: Readonly<Record<WorkId, Work>> }   // 1st: at most one non-terminal; keyed so 2nd can lift it
export declare const WorkDocToken: unknown; // defineDoc<WorkDoc>({kind:"gw.work", version:1, scope:"conversation", history:"latest", fork:"initial", initial, checkpointWhen: ()=>true})

/** Events: every way business state may change. Closed union => exhaustive reduce. */
export type WorkEvent =
  | { t: "start"; workId: WorkId; kind: string; brief: string; contextAt: EntryId; corr: Corr }
  | { t: "progress"; workId: WorkId; runId: number; label: string; notable: boolean; carry: JsonValue | null }
  | { t: "ask"; workId: WorkId; runId: number; question: { id: QuestionId; text: string; blocking: boolean }; carry: JsonValue | null }
  | { t: "finish"; workId: WorkId; runId: number; revSeen: number; result: { summary: string; body: string }; carry: JsonValue | null }
  | { t: "fail"; workId: WorkId; runId: number; cause: string }
  | { t: "answer"; workId: WorkId; qid: QuestionId; text: string }
  | { t: "revise"; workId: WorkId; directiveId: string; text: string }
  | { t: "cancel"; workId: WorkId; by: "user" | "recovery" }
  | { t: "recovered"; bootId: string }                               // reconcile("boot")
  | { t: "check"; workId: WorkId; liveness: Liveness }               // reconcile(tick): may emit a silence / cannot-verify notice

export type Liveness = "live" | "missing" | "parked" | "unknown";     // observed from Durable, never stored as truth

/** User-facing state is DERIVED, never stored. Two orthogonal axes keep "waiting for answer" != "blocked". */
export interface Verdict {
  readonly state: "idle" | "running" | "blocked" | "failed" | "cannot_verify" | "done" | "cancelled";
  readonly waitingOn: readonly Question[];       // open questions (blocking or not). running + waitingOn != blocked.
  readonly facts: { label?: string; progressAt?: number; liveness: Liveness };
}
/** running & liveness!="live"(past grace) => cannot_verify. Pure. The ONE definition used by the prompt section, notices and gateway.inspect(). */
export declare function verdictOf(w: Work | undefined, liveness: Liveness, now: number): Verdict;

export type Notice = { kind: NoticeKind; workId?: WorkId; facts: Record<string, string | number>; corr: Corr };
export type NoticeKind = "started" | "progress" | "asked" | "blocked" | "resumed" | "revised" | "done" | "failed" | "cancelled" | "recovered" | "silence" | "cannot_verify";
export type Effect = { kind: "spawn"; workId: WorkId; runId: number } | { kind: "abort"; workId: WorkId; runId: number };

/**
 * Pure transition. Idempotent by construction: every event is CONDITIONAL on current state, a repeat is a no-op (returns same work, no entries).
 *   - cancel on cancelled/done/failed -> no-op
 *   - answer on non-open question -> no-op ; revise with known directiveId -> no-op ; start while a non-terminal work exists -> rejected
 *   - progress/ask/finish/fail with (runId, status) != current running{runId} -> {stale:true}: caller task must end itself
 */
export declare function reduce(doc: WorkDoc, ev: WorkEvent, now: number):
  | { stale: true }
  | { stale?: false; doc: WorkDoc; entries: EntryDraft[]; effects: Effect[]; rejected?: string };
/*
 * reduce pseudocode for the tricky parts:
 *   finish:  if ev.revSeen < work.directives.length  // a direction change landed while the step ran
 *              -> keep result as a partial gw.artifact, status stays running, carry=ev.carry, NO "done" notice; runner is re-stepped with new directives
 *            else status=done; entries=[gw.event, gw.artifact(body), gw.notice("done", short), gw.result(body)]  // notice BEFORE result: order = delivery order
 *   ask:     question appended. if blocking: status=blocked{on:[id]}; effects=[] (task ends in the same commit). else status unchanged.
 *   answer:  question answered. if status.blocked and no open blocking question remains:
 *               status=running{runId: prevRunId+1}; effects=[spawn(runId+1)]; notice "resumed"
 *   cancel:  status=cancelled; effects=[abort(runId)] only if status was running; artifacts untouched.
 *   check:   if status running: v=verdictOf(...); if (v.state=="cannot_verify" || now - max(progress.at,lastNoticeAt) >= policy.silenceMs) -> notice(silence|cannot_verify, facts)
 *            else no entries. (No notice without a fact to report: this is the anti-spam rule.)
 *   Every entry's data carries {workId, runId?, corr}; kind in {gw.event (history: from->to, cause), gw.notice, gw.artifact, gw.result}. None has `model` -> invisible to the chat model.
 */

/** The ONLY function that writes WorkDoc. Runs inside any caller's commit (tool, task phase, reconcile) so state+history+notice+spawn are atomic. */
export declare function commitEvent(tx: Tx, ev: WorkEvent, now: number): Promise<{ stale: boolean; effects: Effect[]; rejected?: string }>;
/* pseudocode: doc = await tx.doc(WorkDocToken, convId); r = reduce(doc, ev, now); if stale return;
 *   write r.doc; for e of r.entries tx.appendEntry(convId, e);   // (Tx.entry is a read)
 *   for spawn effects tx.createTask(WorkTask, {workId, runId}, {ownership:{kind:"conversation"}, background:true});
 *   return effects (abort effects executed by caller AFTER commit: abortTask is not transactional). */

/** After-commit executor for abort effects. Idempotent: abortTask on a terminal task returns "terminal". */
export declare function runAfterCommit(h: Harness, effects: Effect[], ctx: Context): Promise<void>;

// ====================================================================================================
// src/run.ts -- the work task (thin) + WorkKind port
// ====================================================================================================

/** What a plugin provides to make a kind of work happen. The 1st has one (draft). 2nd's lane-supervisor-over-a-conversation is another WorkKind. */
export interface WorkKind {
  readonly kind: string;
  /** One-line description shown to the chat model in tool docs (so "kind" is not a hard-coded list). */
  readonly describe: string;
  /** One bounded step. Must honor `signal` (abort + deadline). Pure w.r.t. Durable: it never commits; it RETURNS what happened. */
  step(input: StepInput): Promise<StepResult>;
}
export interface StepInput {
  readonly brief: string;
  readonly directives: readonly string[];
  readonly answers: readonly { question: string; answer: string }[];
  readonly carry: JsonValue | null;
  readonly background: () => Promise<readonly unknown[]>;   // chat context up to work.contextAt (lazy; runtime.context(convId,{at}))
  readonly models: Models;                                  // HarnessOptions.models via runtime.models
  readonly signal: AbortSignal;                             // task abort OR step deadline
  readonly revSeen: number;                                 // directives.length at step start; echoed by finish
}
export type StepResult =
  | { kind: "progress"; label: string; notable: boolean; carry: JsonValue | null }
  | { kind: "ask"; question: { id: string; text: string; blocking: boolean }; carry: JsonValue | null }
  | { kind: "done"; result: { summary: string; body: string }; carry: JsonValue | null }
  | { kind: "fail"; cause: string };

export interface WorkTaskInput { readonly workId: WorkId; readonly runId: number }
export type WorkTaskState = { phase: "step" };         // ALL durable state lives in WorkDoc; the task is only "who is running the loop"
export declare const WorkTask: unknown;                   // defineTask<WorkTaskInput, WorkTaskState, "ended">({ name:"gw.work", version:1, initial:()=>({phase:"step"}), phases:{step}, abort })
/*
 * step phase pseudocode (one invocation = one runner step; Durable re-invokes the phase until terminal):
 *   const w = await rt.commit(tx => readWork(tx, input.workId))        // read through tx (README: read only via tx inside commit)
 *   if (!isRunning(w, input.runId)) return end(rt)                      // cancelled / blocked / superseded => terminal no-op. Never resurrects.
 *   kind = kinds.get(w.kind); sig = anySignal(rt.signal, deadline(policy.stepMs))
 *   res  = await kind.step({...from w, models: rt.models, signal: sig})  // may take minutes; chat is unaffected (background task)
 *   await rt.commit(async (tx, cur) => {                                // rejects automatically if the task carries an abort mark
 *     ev = toEvent(res, input)                                          // progress|ask|finish|fail
 *     r = await commitEvent(tx, ev, rt.now())
 *     if (r.stale) return terminal("ended")
 *     if (res.kind == "ask" && res.question.blocking || res.kind in {"done","fail"}) return terminal("ended")   // segment ends atomically with the state change
 *     return { status:"running", checkpoint:{phase:"step"} }            // next step; checkpoint bounds replay
 *   })
 *   Runner exceptions/timeouts -> fail event (cause recorded) -- never silent. Crash mid-step: Durable re-runs the phase (step is re-executed;
 *   models calls repeat: at-least-once, no external effects exist in 1st, so acceptable).
 * abort handler: commit terminal outcome only; business status was already set by the cancel event.
 */

// ====================================================================================================
// src/chat.ts -- chat-side surface of work (the ONLY non-task writer)
// ====================================================================================================

export interface CoreDeps { harness: () => Harness; kinds: ReadonlyMap<string, WorkKind>; policy: Policy; now: () => number }
/** Extension "gw.core". Tools: work.start{kind,brief} work.revise{text} work.answer{qid?,text} work.cancel{}. All `replay:"safe"` (events are conditional/idempotent; key = toolCallId). */
export declare function coreExtension(deps: CoreDeps): Extension;
/*
 * Tool = validate args -> conversation.commit(commitEvent) -> after-commit effects. No other logic. No tool for "status": the section renders it.
 * section("work"): re-rendered each request from WorkDoc via verdictOf(): current work, verdict, open questions (id+text), last 3 gw.notice texts.
 *   => the chat model answers "어떻게 돼가?" from facts, and never has to remember what the Gateway already said (invisible entries).
 * section("rules"): fixed, tiny: use only these tools; unknown facts -> ask (work.start with questions / reply), never invent; no external actions (none exist).
 * work.answer without qid: if exactly one open question -> it; else tool returns an error result "ambiguous: <open ids>" and the model asks the user.
 *   ^ THE SEAM for deferred answer->question matching: replace this one function (`resolveQuestion`), nothing else changes.
 */
export declare function resolveQuestion(open: readonly Question[], qid: string | undefined, utterance: string): QuestionId | { ambiguous: readonly QuestionId[] };

// ====================================================================================================
// src/reconcile.ts -- recovery and periodic check are the SAME function
// ====================================================================================================

export interface Policy { readonly silenceMs: number; readonly checkEveryMs: number; readonly stepMs: number; readonly graceMs: number }
export type ReconcileReason = "boot" | "tick" | "reconnect";
export declare function reconcile(g: GatewayRuntime, reason: ReconcileReason, ctx: Context): Promise<void>;
/*
 * pseudocode (idempotent; safe to run any number of times; one in-process single-flight):
 *   span gw.reconcile(reason)
 *   for work of non-terminal-or-live works:
 *     live = await probe(task for work)                         // Liveness from harness.inspect()/tx.scanTasks({kind:"gw.work"})  UNVERIFIED field names
 *     switch status:
 *       running : live=="missing" -> if reason=="boot": commitEvent(check) then spawn a new segment (same runId) -- only place besides `answer` that spawns
 *                 live=="parked"  -> notice cannot_verify (operator must retryTask); never auto-retry
 *                 else            -> commitEvent({t:"check", liveness})
 *       blocked : commitEvent(check)  (reminder of the open question, throttled by silenceMs/lastNoticeAt)
 *       cancelled|done|failed : if live!="missing" -> abortTask (idempotent). NEVER spawn.
 *   if reason=="boot": commitEvent({t:"recovered", bootId}) once per bootId -> notice with real facts (what is running/blocked/cancelled)
 *   if reason=="reconnect": same notice kind "recovered" with facts.link="surface"
 *   timer: setInterval(checkEveryMs) -> reconcile("tick"). The timer holds NO state; a missed tick is recomputed from lastNoticeAt/progress.at.
 */

// ====================================================================================================
// src/delivery.ts -- Surface seam + cursor pump
// ====================================================================================================

/** The undecided input/output surface. NARROW: no platform type crosses it. */
export interface Surface {
  readonly id: string;                                   // "cli" | "telegram:<bot>" ; part of requestId and cursor key
  /** Start receiving. `sink.inbound` resolves once the message is DURABLY ADMITTED (adapter may then ack the platform). Must stay open until signal aborts. */
  open(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  /** At-least-once. `key` = EntryId; adapter SHOULD dedupe on it. Return "unknown" if it cannot tell (never throw for "maybe sent"). */
  send(out: Outbound): Promise<"delivered" | "unknown">;
}
export interface InboundMessage { readonly id: string; readonly text: string; readonly author?: string; readonly at: number }  // id = platform message id
export interface SurfaceSink {
  inbound(m: InboundMessage): Promise<void>;
  link(state: "up" | "down"): void;                      // reconnects -> opsEvent + reconcile("reconnect")
}
export interface Outbound { readonly key: EntryId; readonly text: string; readonly kind: "reply" | "notice" | "result"; readonly corr: Corr }

/** `gw.delivery` doc: { cursor: Record<surfaceId, EntryId> }. SINGLE writer = the pump. */
export declare function flush(g: GatewayRuntime, ctx: Context): Promise<void>;
/*
 * pseudocode (single-flight; run after every commit that may add entries (hook afterResponse + commitEvent callers) and at boot):
 *   cur = cursor[surface.id]
 *   for entry of conversation.entries({order:"ascending"}, limit, pageCursor)  // outside commit; minEntryId is INCLUSIVE => keep a Page cursor, do not re-send cur:
 *     out = toOutbound(entry)           // isOutbound: pi.assistant final text (no tool calls) UNVERIFIED shape | gw.notice -> render | gw.result -> body ; else skip (but advance)
 *     if out: span gw.deliver(Corr from entry.data); r = await surface.send(out)
 *     commit cursor = entry.id          // AFTER send. crash between => same entry re-sent with same key (at-least-once, dedupe at surface)
 *   Reply to an inbound is NOT special-cased: it is just the next assistant entry. Restart cannot lose or duplicate beyond the one in-flight entry.
 *   renderNotice(n): pure, deterministic text from facts; plugin may override per NoticeKind. NO model call => no invented percentages.
 */

// ====================================================================================================
// src/plugin.ts -- core/plugin boundary
// ====================================================================================================

/** Everything a plugin may contribute. Closed. Adding a field here = a core change (deliberate friction). */
export interface GatewayPlugin {
  readonly name: string;
  readonly workKinds?: readonly WorkKind[];
  readonly extension?: Extension;                                         // Durable extension: extra tools/sections/hooks for the chat (e.g. persona)
  readonly renderNotice?: (n: Notice) => string | undefined;              // undefined = fall through to core default
  readonly surface?: Surface;                                             // at most one in total (enforced at boot)
}
/** Chord packaging: default export of a plugin module. Registers the contribution in Chord registry `Gateway.plugins` from a lifetime:"host" object. */
export declare function pluginFacet(p: GatewayPlugin): unknown /* FacetDefinition */;
/* core: host = createHost({name:"gateway", self:{kind:"host"}}); await host.load(opts.plugins); read host.registry(GatewayPlugins) -- UNVERIFIED that a host-level
 * registry read outside a root works as FacetApi.registry does; fallback: facets push into a plain array held by the loader closure (still one authoring path). */

// ====================================================================================================
// src/gateway.ts -- composition (deep module: tiny surface, everything above hidden)
// ====================================================================================================

export interface GatewayOptions {
  readonly storage: unknown;                     // Durable Storage
  readonly models: Models;
  readonly model: { provider: string; modelId: string };
  readonly telemetry?: TelemetryContext;
  readonly surface?: Surface;                    // or from a plugin
  readonly plugins?: readonly (string | URL)[];
  readonly policy?: Partial<Policy>;
}
export interface Gateway {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Read-only, derived: the operator's task-state view (req 7c). Business truth is WorkDoc; this never writes. */
  inspect(): Promise<{ verdict: Verdict; work?: Work; events: readonly unknown[] }>;
}
export declare function createGateway(opts: GatewayOptions): Promise<Gateway>;

/** Private to the package (not exported from index): the wiring bag passed between src/* files. */
export interface GatewayRuntime { harness: Harness; chat: Conversation; surface: Surface; kinds: ReadonlyMap<string, WorkKind>; policy: Policy; telemetry: TelemetryContext; bootId: string }

/*
 * start() order matters:
 *   1. Harness.open(storage, {models, registry, telemetry, onReport: (e,info)=>opsEvent("error",...), settings:{restartLimit:3}}, ctx)
 *      registry = createRegistry(); install(coreExtension(deps)); install each plugin.extension.   (NO CodingTools: no bash/write => no external action possible)
 *   2. chat = harness.root(ctx, {agent:{model}})
 *   3. reconcile("boot")          // cancelled tasks get abort-marked BEFORE the scheduler may run them
 *   4. harness.resume()
 *   5. surface.open(sink)         // sink.inbound = span gw.inbound -> chat.submit({type:"input", content, requestId:`in:${surface.id}:${m.id}`, whenBusy:"followUp",
 *                                 //                                      entry:{kind:"gw.user", data:{author,surface}}}); returns after admission. Duplicate platform redelivery => same requestId => same submission.
 *   6. flush(); setInterval(reconcile("tick"), checkEveryMs)
 * stop(): abort surface signal, clear timer, flush(), harness.close()  (open work remains durable; stop is NOT cancel).
 * Harness.closed rejects (storage error) -> host loop reopens (createGateway again); ops event "error".
 */
