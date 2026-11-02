/**
 * Gateway, 1st milestone: SYNTHESIZED design sketch. Base = arena candidate c1 (lead + lane), with grafts from c3 and c2 and the
 * cross-judge's Durable corrections applied. NOT compilable as-is; bodies are `not implemented`. Nothing compiled or run.
 *
 * DECISION BEHIND THIS SHAPE (user, after the first synthesis): "Lead does conversation, supervision and orchestration; the
 * actual work is done by a lane or subagent." => the job runs in its own LANE conversation; the lead (Main) never does the work.
 * The earlier single-conversation base (c3) is kept under ./alt for reference.
 *
 * CHANGES vs the original c1 sketch (see rationale.md "Synthesis decision"):
 *   - Notice TASK removed (c3/judge graft): notices are deterministic, model-less entries written in the SAME commit as the state
 *     change and delivered by the cursor pump. So there is ONE task kind (Relay), not two.
 *   - Work conversation renamed LANE; subagent = an optional lane tool contributed by a plugin (foreground-owned, cannot recurse).
 *   - Surface.deliver returns "delivered" | "unknown" (c3). reconcile(reason) is one function for boot/reconnect (c3).
 *   - Durable corrections: run settle values are "done" | "unanswered"; extensions/tools are objects, not name strings;
 *     Tx.entry is a read (writes = tx.appendEntry); outside a commit read the transcript with Conversation.entries + a Page cursor
 *     (minEntryId is INCLUSIVE); doc roots must be JsonObject => `type`, not `interface`; never await runtime reads inside a
 *     commit callback; sqlite telemetry takes a db handle, not a path.
 *
 * (Original c1 header follows.)
 * Gateway, 1st milestone: design sketch (candidate c1).
 *
 * SHAPE IN ONE SENTENCE
 *   A small core owns ONE state machine (the Work record, one Durable doc, one pure reducer, one commit helper) plus
 *   two tiny durable tasks (Relay, Notice) and two long-lived conversations (Main for chat, Work for the job);
 *   everything user-facing or policy-like (surface, silence policy, logs, telemetry store, extra tools) is a Chord-loaded
 *   plugin that can only READ the Work record and contribute Durable extensions / event sinks.
 *
 * MODULE MAP (6 files, no deeper than 2 hops from `gateway.ts` to any behavior)
 *   gateway.ts     PUBLIC. createGateway(): start/receive/stop/inspect. Host loop, supervise/reopen, recovery, egress pump,
 *                  correlation + telemetry attachment points.            (core, deep module)
 *   work.ts        PUBLIC types + applyWork/phaseOf/observe. Work record, pure reducer (private), the ONLY writer. (core)
 *   builtin.ts     PRIVATE. Durable extension "gateway": Main tools + sections, Lane tools, Relay task (the only task kind).   (core)
 *   plugin.ts      PUBLIC. GatewayPlugin, Surface, definePlugin() (hides Chord facet/registry boilerplate).        (core seam)
 *   plugins/*      OUT OF CORE: consoleOpsLog, pulse, sqliteTelemetry, cli-surface ... one file each.
 *   index.ts       re-exports ONLY: createGateway, definePlugin, types from work.ts/plugin.ts. Nothing from builtin.ts.
 *
 * PI PACKAGES (1.4.0, exact pin; all experimental)
 *   @earendil-works/pi-durable  conversations, docs, tasks, scheduler, requestId dedupe, onReport, resume, subscribeCommits/subscribeClose
 *   @earendil-works/chord       plugin container (defineFacet + defineRegistry{conflict:"error"} + FacetApi.signal),
 *                               and `Context` which every Durable call requires (BACKGROUND_CONTEXT)
 *   @earendil-works/pi-telemetry TelemetryContext handed to Harness (HarnessOptions.telemetry) + core spans/metrics
 *   @earendil-works/pi-ai       Models, required by Harness.open (not a design choice)
 *   typebox                     tool parameter schemas (Durable defineTool takes TSchema)
 *   Optional plugin only:       @earendil-works/chord/telemetry-sqlite + chord/sqlite/node (queryable span store)
 *   Deliberately NOT used in 1st: pi-codemode, durable/tools CodingTools (no external action allowed), tool-search,
 *                               chord links/manager/ws/reload, Durable Object hosting.
 */

import type { Static, TSchema } from "typebox";
import type { Context } from "@earendil-works/chord/context";
import type { PluginRef } from "@earendil-works/chord";                        // verified: PluginRef = Facet | string | URL
import type { Extension, Storage, ConversationId, EntryId, TaskId } from "@earendil-works/pi-durable"; // verified exports
import type { TelemetryContext } from "@earendil-works/pi-telemetry";           // verified
type Models = unknown;   // UNVERIFIED import path: not exported from the pi-durable root; Durable's d.ts references pi-ai

/* ====================================================================================================
 * 0. USAGE (the spec; the types below are derived from it)
 * ==================================================================================================== */

/** 0.1 Host process composes the Gateway. One storage, one process. */
async function hostMain() {
  const gateway = createGateway({
    storage: await openNodeSqliteStorage("./gateway.sqlite"),      // verified path: pi-durable/storage/sqlite/node
    models,                                                          // pi-ai Models; the Gateway never reads env itself
    model: { provider: "anthropic", modelId: "…" },                  // one model for Main and Work in 1st
    telemetry: await sqliteTelemetry("./gateway-trace.sqlite"),      // any pi-telemetry TelemetryContext; default NOOP
    policy: { silenceAfterMs: 20 * 60_000 },                         // UNDECIDED default; only the pulse plugin reads it
    plugins: [
      consoleOpsLog(),                  // operations log + conversation log tail, JSON lines to stdout (format = plugin's)
      pulse(),                          // proactive "still silent -> look at real state -> tell the user"
      telegramSurface({ token }),       // the input/output surface is just another plugin
    ],
  });
  const report = await gateway.start();  // opens Harness, installs extensions, sweeps, resumes, announces recovery
  process.on("SIGTERM", () => gateway.stop());
}

/** 0.2 Plugin author adds a plugin: one object, no Chord/Durable ceremony visible. */
export const dailyDigest = definePlugin({
  name: "daily-digest",
  extensions: [{ for: ["main"], extension: defineExtension({ name: "daily-digest", tools: [/* defineTool(...) */] }) }],
  onEvent: (e) => { /* GatewayEvent: fire-and-forget; throwing is reported as extension_error, never blocks core */ },
  start: async (api) => { /* api.works(), api.probe(id), api.check(id,...); torn down by api.signal */ },
});

/** 0.3 One end-to-end walk. Left = who calls, right = what happens in truth. */
async function walkthrough(gw: Gateway) {
  // (1) chat. Surface calls sink.receive; internally gateway.receive:
  await gw.receive({ id: "tg:101", text: "Gateway 요구를 같이 얘기해보자 …", at: Date.now() });
  //     -> span gateway.receive{messageId}; main.submit({requestId:"tg:101", entry:{kind:"gateway.user"}})  (deduped)
  // (2) hand-off. Main model calls tool hand_off({title, conditions}) during its run for message tg:140.
  //     ONE commit: Work{status:active, brief r1, origin.messageId=tg:140} appended to gateway.works,
  //                 + LANE conversation created (ownerless) + Relay task(send, chatDigest) created + audit entry + notice("handoff").
  //     Relay.send gates on live status, then workConv.submit({requestId:"relay:<taskId>"}); Main replies "맡겼어요".
  // (3) chat continues: Main is idle/answers normally (separate conversation, separate run). Main's "work" section renders
  //     Work state from the doc on every request, so "어떻게 돼가?" is answered from truth.
  // (4) question. Lane model calls tool ask({text:"분량은?", blocking:false}). One commit: Question q1 open + notice entry
  //     (templated text from facts, no model call). Lane continues. The cursor pump delivers the notice to the surface.
  //     Later ask({blocking:true}) => phaseOf(work) becomes "blocked(needs_answer)" with a notice; daily chat unaffected.
  //     The lane may fan out to subagents (plugin tool `subagent`, foreground-owned by the lane); the lead never sees them.
  // (5) answer. User: "A4 한 장으로". Main model calls answer_question({text}); resolver picks q1 (only one open).
  //     One commit: q1 answered; if it was the blocker phase returns to "running"; Relay(send:"answer") created.
  // (6) direction change. Main model calls revise_work({conditions}) -> Work.brief r2 + Relay(send:"revise", steer).
  // (7) cancel.  Main model calls cancel_work(). One commit: status=cancelled (absorbing) + audit; then (post-commit,
  //     re-done by the sweep on any restart) workConv.abort(), abortTask(every live Relay/Notice of that work).
  // (8) restart mid-way. start(): open -> install extensions -> sweep(cancelled => abort again; never create anything)
  //     -> resume() -> OpEvent{recover} -> Notice("recovered") only if some Work is non-terminal. Cancelled work stays dead.
  // (9) completion. Relay.await sees the lane run settle "done": ONE commit: reducer run.ended => status done, result ref,
  //     entries [notice("done", short), result(body)] appended in that order. The pump delivers them in order => "끝났어요" first,
  //     then the draft. Cursor advances only after deliver() (at-least-once, stable Outbound.id).
  const w = await gw.inspect.works();           // operator: truth
  const h = await gw.inspect.history(w[0]!.id); // operator: state-change history with cause IDs
}

/* ====================================================================================================
 * 1. work.ts : THE state machine (single owner of "what is the task doing")
 * ==================================================================================================== */

export type WorkId = string;
export type QuestionId = string;
export type MessageId = string; // surface-namespaced stable id, e.g. "tg:140"; also the Main submission requestId

/** Stored lifecycle. NOTE: "blocked" and "awaiting answer" are NOT stored here (see phaseOf/observe). */
export type Lifecycle =
  | { kind: "active" }
  | { kind: "done"; result: ResultRef }
  | { kind: "failed"; cause: string }       // run ended "unanswered", task faulted, etc. Operator-visible cause string.
  | { kind: "cancelled"; by: "user" | "operator" };  // ABSORBING: no event leaves this state; see reduce()

export type ResultRef = { conversationId: ConversationId; entryId: EntryId };

export type Question = {
  id: QuestionId;                 // deterministic: `${toolTaskId}` so a replayed tool call is idempotent
  text: string;
  /** true = the worker declares it cannot proceed without the answer. This flag is the ONLY source of "blocked". */
  blocking: boolean;
  status: "open" | "answered" | "moot";  // moot: work finished without it
  askedAt: number;
  answer?: { text: string; viaMessage?: MessageId; at: number };
};

export type Work = {
  id: WorkId;
  rev: number;                    // +1 per applied event; audit entries carry it
  origin: { messageId: MessageId };
  conversationId: ConversationId; // the Work conversation (ownerless). Same commit as the record.
  brief: { title: string; conditions: string[]; revision: number };
  lifecycle: Lifecycle;
  /** Infra halt (task parked by restartLimit, etc.). Written only by the host's onReport mapping. */
  halt?: { reason: "parked" | "task_outdated"; at: number };
  questions: Question[];
  /** Last meaningful signal from the worker (progress note, question, start). Pulse compares against `now`. */
  signal: { at: number; note?: string };   // no percentage field exists, on purpose
  lastNoticeAt?: number;
};

/** DERIVED, never stored. The four user-facing states of requirement 3 minus cannot_verify (needs evidence). */
export type Phase = "running" | "blocked" | "done" | "failed" | "cancelled";
export function phaseOf(w: Work): Phase { throw new Error("not implemented");
  // active && (halt || some question open && blocking) -> blocked ; active -> running ; else lifecycle.kind
}

/** Evidence gathered at check time from Durable (task graph, live doc); NOT from logs or traces. */
export type Evidence = {
  workConversationBusy: boolean | "unknown";
  liveRelays: number | "unknown";
  surfaceUp: boolean | "unknown";
};
export type Observed =
  | { kind: "running"; lastSignalAt: number; note?: string }
  | { kind: "awaiting_answer"; questions: QuestionId[] }  // open NON-blocking questions; work still running
  | { kind: "blocked"; reason: "needs_answer" | "parked" | "task_outdated"; questions: QuestionId[] }
  | { kind: "failed"; cause: string } | { kind: "cancelled" } | { kind: "done" }
  | { kind: "cannot_verify"; why: string };
/** Pure. running+no liveRelay+idle conversation => cannot_verify (we must not claim "running" without evidence). */
export function observe(w: Work, e: Evidence): Observed { throw new Error("not implemented"); }

/** Every way the record can change. Closed union => reducer exhaustiveness is a compile error. */
export type WorkEvent =
  | { type: "handoff"; work: Pick<Work, "id" | "origin" | "conversationId" | "brief"> }
  | { type: "revise"; workId: WorkId; conditions: string[]; cause: Cause }
  | { type: "ask"; workId: WorkId; question: Pick<Question, "id" | "text" | "blocking"> }
  | { type: "answer"; workId: WorkId; questionId: QuestionId; text: string; cause: Cause }
  | { type: "progress"; workId: WorkId; note: string }
  | { type: "run.ended"; workId: WorkId; relayId: TaskId; outcome: { status: "done"; result: ResultRef; text: string } | { status: "unanswered"; reason: string }   // Durable settle values; NOT "answered" }
  | { type: "cancel"; workId: WorkId; by: "user" | "operator"; cause: Cause }
  | { type: "halt"; workId: WorkId; reason: "parked" | "task_outdated"; taskId: TaskId }
  | { type: "check"; workId: WorkId; observed: Observed };   // the ONLY event a plugin may dispatch (see PluginApi.check)

/** IDs that join input -> processing -> task -> response. Stored in audit entries and span attributes. */
export type Cause = { messageId?: MessageId; submissionId?: string; taskId?: TaskId; callId?: string };

/** Side effects the reducer REQUESTS. They are interpreted inside the same commit (tasks) or after it (aborts). */
type Effect =
  | { type: "relay"; workId: WorkId; intent: "brief" | "revise" | "answer"; text: string; whenBusy: "steer" | "followUp" }
  // GRAFT(c3): notices are NOT tasks. The reducer returns them as model-less entries `gateway.notice` (+ `gateway.result` for the body),
  // appended in the same commit; order of entries = order of delivery ("tell first, short, then the result").
  | { type: "abort-runs"; workId: WorkId };               // post-commit; the sweep repeats it after any restart

export type NoticeKind = "handoff_ack" | "question" | "blocked" | "unblocked" | "progress" | "silence" | "result" | "failed" | "recovered" | "reconnected";

/** PRIVATE (not exported): reduce(works, event, now) -> { works, effects, transition? }. Pure, total, idempotent:
 *  - unknown workId or lifecycle !== active  => returns input unchanged, effects [] (this is what kills resurrection)
 *  - ask/answer with an existing question id => unchanged (replayed tool call)
 *  - run.ended with relayId already folded    => unchanged
 *  - handoff while another Work is active     => rejected (1st = one task), returned as `rejected` so the tool can tell the model
 *  pseudocode:
 *    switch(event.type){ case "cancel": if(active) lifecycle=cancelled; effects=[abort-runs, ...] ; ...
 *    case "run.ended": if(phaseOf==="blocked") {noop: worker stopped to wait} else if answered: done+result+notice(result)+questions->moot
 *    case "check": if(now - lastNoticeAt < policy.minNoticeGapMs) noop else lastNoticeAt=now + notice("silence", observed) */
type Reduced = { works: Work[]; effects: Effect[]; rejected?: string; transition?: { workId: WorkId; from: Phase | null; to: Phase } };

/** THE ONLY WRITE PATH. Called inside a Durable commit (tool.commit / task runtime.commit / session.commit).
 *  1. read doc gateway.works  2. reduce  3. write doc + append audit entry `gateway.transition` to Main (display-only write,
 *  not shown to the model)  4. create the Relay task + append notice/result entries for the effects in the same tx (atomic with state)
 *  5. add span event with Cause ids to the caller's span.  Returns post-commit effects for the caller to run. */
export async function applyWork(tx: unknown /* Tx */, event: WorkEvent, now: number): Promise<{ afterCommit: Effect[]; rejected?: string }> {
  throw new Error("not implemented");
}

/* ====================================================================================================
 * 2. plugin.ts : the seam (what a plugin may do)
 * ==================================================================================================== */

/** 2.1 Undecided input/output surface lives entirely behind this. No transport types cross it. */
export interface Surface {
  readonly name: string;                       // namespaces ids and the egress cursor
  /** Called once by core. Surface pushes inbound text through `sink`; must call sink.status on connect/drop. */
  start(sink: SurfaceSink, signal: AbortSignal): Promise<void>;
  /** At-least-once. `out.id` is a STABLE idempotency key (the Main entry id); surfaces that can, dedupe on it. */
  deliver(out: Outbound, signal: AbortSignal): Promise<"delivered" | "unknown">;   // GRAFT(c3): ambiguous send is explicit; never throw for "maybe sent"
}
export interface InboundMessage { id: string /* stable platform id */; text: string; from?: string; at: number }
export interface Outbound { id: string; text: string; causedBy: { entryId: EntryId; workId?: WorkId } }
export interface SurfaceSink {
  receive(msg: InboundMessage): Promise<void>;                        // = gateway.receive with name-spaced id
  status(s: "up" | "down" | "reconnected", detail?: string): void;   // -> OpEvent; "reconnected" also -> Notice
}

/** 2.2 What the core emits for observers. Facts only, no behavior. Sinks cannot affect core. */
export type GatewayEvent =
  | { type: "op"; at: number; op: "start" | "stop" | "recover" | "storage.reopen" | "surface.up" | "surface.down" | "surface.reconnected" | "error"; cause?: string; ids?: Cause }
  | { type: "transition"; at: number; workId: WorkId; rev: number; from: Phase | null; to: Phase; cause: Cause }
  | { type: "conversation"; at: number; entryId: EntryId; role: "user" | "assistant" | "notice"; text: string }
  | { type: "egress"; at: number; outbound: string; surface: string; ok: boolean; ms: number };

/** 2.3 Read-only window for background plugins. No Durable handle, no Tx, no Harness. */
export interface PluginApi {
  readonly signal: AbortSignal;                      // aborted on stop() or when the facet is unloaded
  readonly policy: Readonly<Policy>;
  works(): Promise<readonly Work[]>;
  probe(id: WorkId): Promise<Evidence>;
  /** dispatches {type:"check"}; reducer dedupes/rate-limits and creates the Notice. Plugins cannot dispatch anything else. */
  check(id: WorkId, observed: Observed): Promise<void>;
}

export interface PluginExtension { for: ("main" | "lane")[]; extension: Extension }
export interface GatewayPlugin {
  readonly name: string;                               // registry key, conflict:"error" => duplicate plugin fails start()
  readonly extensions?: readonly PluginExtension[];    // Durable tools/sections/hooks; installed BEFORE resume()
  readonly surface?: Surface;                          // at most one surface plugin in 1st (start() validates)
  readonly onEvent?: (e: GatewayEvent) => void;
  start?(api: PluginApi): void | Promise<void>;
}
/** Hides Chord: builds a FacetDefinition whose setup serves a `lifetime:"host"` local object that
 *  `self.register(Plugins, { [name]: plugin })`. UNVERIFIED: exact `local(...)` contract shape for an empty-input host object. */
export declare function definePlugin(plugin: GatewayPlugin): PluginRef;

/* ====================================================================================================
 * 3. gateway.ts : the public surface of the core
 * ==================================================================================================== */

export interface Policy { silenceAfterMs: number; minNoticeGapMs: number; checkEveryMs: number } // all UNDECIDED defaults

export interface GatewayOptions {
  storage: Storage;
  models: Models;
  model: { provider: string; modelId: string };
  plugins: readonly PluginRef[];
  telemetry?: TelemetryContext;                // default NOOP_TELEMETRY_CONTEXT; handed to Harness.open({telemetry})
  policy?: Partial<Policy>;
  now?: () => number;                          // Harness clock; tests
}

export interface Gateway {
  /** Idempotent. Order matters and is the whole recovery story:
   *    1 chord host.load(plugins) -> Plugins registry     2 Durable registry.install(builtin + plugin extensions)
   *    3 Harness.open(storage, {registry, telemetry, onReport})   4 ensure Main = harness.root(agent main)
   *    5 sweep()   6 harness.resume()   7 plugin.start / surface.start   8 egress pump   9 recovery Notice
   *  Extensions are installed before resume() because Durable stores only extension NAMES; missing code => tasks blocked. */
  start(): Promise<StartReport>;
  /** Surface/host entrypoint. Idempotent per msg.id. */
  receive(msg: InboundMessage): Promise<void>;
  stop(): Promise<void>;
  readonly inspect: Inspect;                   // operator reads, all derived from truth
}
export interface StartReport { reopened: boolean; works: { id: WorkId; phase: Phase }[]; swept: { aborted: number } }
export interface Inspect {
  works(): Promise<readonly Work[]>;
  history(id: WorkId): Promise<readonly { rev: number; from: Phase | null; to: Phase; at: number; cause: Cause }[]>; // audit entries
  transcript(after?: EntryId, limit?: number): Promise<readonly { entryId: EntryId; role: string; text: string }[]>;
}
export declare function createGateway(options: GatewayOptions): Gateway;

/* ---- private to gateway.ts (signatures shown because they carry the tricky logic) ---- */

/** receive: the ONLY inbound path. Opens span `gateway.receive` {surface,messageId} and submits inside it, so Durable's
 *  `pi.durable.submit` links to it and the stored carrier flows to every task created by this input's run. */
async function receiveImpl(msg: InboundMessage): Promise<void> {
  // await telemetry.startSpan({name:"gateway.receive", attributes:{ "gateway.message.id": msg.id }}, span =>
  //   main.submit({ type:"input", content: msg.text, requestId: msg.id, whenBusy:"followUp",
  //                 entry:{ kind:"gateway.user", data:{ surface, id: msg.id, from: msg.from }} }, withTelemetry(ctx, span)))
  throw new Error("not implemented");
}

/** sweep: idempotent reconcile of intent vs reality. Runs before resume() and may be run any time.
 *  for each Work with lifecycle cancelled: workConv.abort(); abortTask(every live gateway.relay with input.workId)
 *  for each Work active with live relay count 0 and non-empty brief: create a Relay("send", intent:"brief") ONLY IF no relay
 *    and the work conversation has no submission yet (guards a crash between commit and relay creation: impossible by
 *    construction because both are in one commit; kept as a cheap assertion that logs OpEvent error instead of acting) */
async function sweep(): Promise<{ aborted: number }> { throw new Error("not implemented"); }
/** GRAFT(c3): sweep IS `reconcile(reason)`: one idempotent function for "boot" and "reconnect" (periodic silence checks stay in the pulse plugin
 *  because the silence interval is undecided). Cancelled => abort again, never create; active with no live Relay => recreate Relay ONLY at boot. */
type ReconcileReason = "boot" | "reconnect";

/** Egress pump. Triggered by session.subscribeCommits (verified) + once at start. Single writer of `gateway.outbox`.
 *  for entry in Main entries after cursor[surface] (ascending): if isFinalAssistantText(entry):
 *       span gateway.deliver{entryId}; await surface.deliver({id: entry.id,...}); commit cursor=entry.id   (at-least-once)
 *  Cursor initial value = current tail at first attach (never replay history to a new surface).
 *  Entries delivered: final assistant text, `gateway.notice`, `gateway.result`; others advance the cursor silently.
 *  Read with Conversation.entries(query, limit, pageCursor) OUTSIDE a commit; minEntryId is INCLUSIVE, so keep the Page cursor (or skip the
 *  cursor entry) or it is re-sent on every flush. UNVERIFIED: the predicate for "final assistant text" (tool-call turns excluded). */
async function egressPump(): Promise<void> { throw new Error("not implemented"); }

/** onReport(error, info) -> GatewayEvent{op:"error"|...}; info.type==="task_parked" (verified) on a gateway.relay =>
 *  applyWork({type:"halt"}); a parked Relay is shown, never auto-retried (`retryTask` is an operator action). */
function onReport(error: unknown, info: unknown /* ReportInfo */): void { throw new Error("not implemented"); }

/** supervise: harness.subscribeClose (verified) => emit op storage.reopen, backoff, repeat steps 3-8 of start(). */
async function supervise(): Promise<void> { throw new Error("not implemented"); }

/* ====================================================================================================
 * 4. builtin.ts : the Durable extension "gateway" (PRIVATE)
 * ==================================================================================================== */

/** Docs (verified defineDoc requires checkpointWhen):
 *    gateway.works  scope:"session"  { items: Work[] }       <- THE truth for task state
 *    gateway.outbox scope:"session"  { cursors: Record<surfaceName, EntryId|null> }  <- egress cursor, single writer: egressPump
 */

/** Two agents, selected by extension NAMES (closed lists => the Work agent cannot call anything external):
 *    Main (LEAD) extensions: ["gateway", ...plugins for "main"]   tools: hand_off, revise_work, cancel_work, answer_question
 *                      (lead = conversation + supervision + orchestration; it NEVER performs the work itself)
 *                      section "gateway.work": renders Work + Observed(from doc only) + open questions every request
 *                      section "gateway.rules": "ask, do not invent; never act outside this conversation; Notice facts are the truth"
 *    LANE  extensions: ["gateway", ...plugins for "lane"]   tools: ask, report_progress     (NO file/bash/network tools in core)
 *                      Real work tools are PLUGINS for the lane: e.g. `subagent` (one foreground-owned child conversation per call,
 *                      lane-tools removed from it so it cannot recurse) and later file tools. OPEN: which tools the 1st lane needs.
 *    NOTE: Durable's AgentChange takes Extension[] / ToolRegistration[] OBJECTS, not name strings; the strings above are shorthand. */

/** Tool contracts. All are replay:"safe" because applyWork is idempotent on deterministic ids. */
declare const HandOffParams: TSchema;        // { title: string, conditions: string[] }   Main model summarizes; never numbers
declare const AnswerParams: TSchema;         // { questionId?: string, text: string }     questionId omitted => resolveQuestion()
declare const AskParams: TSchema;            // { text: string, blocking: boolean }
declare const ProgressParams: TSchema;       // { note: string }                          free text, no percent

/** ANSWER-MATCHING SEAM (deliberately shallow, deferred): the default picks the single open question, else returns an
 *  "ambiguous: choose one of [..]" tool error so the Main model re-asks the user. A plugin may replace the whole
 *  tool with wrapTool(answer_question, ...) (verified Durable API) without touching the reducer. */
declare function resolveQuestion(open: readonly Question[], hint: string | undefined): QuestionId | "ambiguous" | "none";

/** hand_off tool body (tricky: everything in one commit).
 *    ctx.commit(async tx => {
 *      const conv = await tx.createConversation({ ownership:{kind:"ownerless"} });
 *      await configure(tx, conv.id, { model, extensions:["gateway", ...workPlugins], tools:["ask","report_progress"] });
 *      const r = await applyWork(tx, {type:"handoff", work:{ id: ulid(api.taskId), origin:{messageId}, conversationId: conv.id, brief }}, now)
 *        // reducer emits Effect relay(intent "brief", text = brief + chatDigest(main))
 *      return r })
 *  messageId comes from the input entry data (gateway.user). chatDigest = verbatim recent user/assistant text turns of Main
 *  (deterministic, capped); NEVER a model paraphrase. Range is an open question. */

/** Relay task: delivers ONE message to the Work conversation and folds the outcome back. Created only by applyWork.
 *  name "gateway.relay", input {workId, intent, text, whenBusy}, ownership {kind:"conversation"} on Main, background:true
 *  (boundary: Main abort/idle never touches it; example 23 pattern, verified).
 *  phases:
 *   send:  work = read gateway.works; if lifecycle !== active -> terminal aborted (NEVER submit).
 *          sub = workConv.submit({type:"input", content:text, whenBusy, requestId:`relay:${taskId}`})   // dedupes on rerun
 *          commit -> checkpoint {phase:"await", submissionId}
 *          then re-read work; if cancelled now -> workConv.abort()  (closes the cancel-vs-submit window)
 *   await: settled = (await harness.submission(id)).wait()      // in-memory wait; rerun-safe after restart
 *          commit(tx => applyWork(tx, {type:"run.ended", workId, relayId:taskId, outcome:from(settled)}) ; terminal completed)
 *   abort: commit terminal aborted (no event; cancel already folded)                                              */

/** (Notice task REMOVED.) Notices are `gateway.notice` entries (no `model` field => invisible to the chat model), rendered by the pure
 *  `renderNotice(kind, facts)` (plugin-overridable, default = templates; NO model call, so no invented percentages). They are appended
 *  by applyWork in the same commit as the transition; the egress pump delivers them. Main learns the facts from its "gateway.work"
 *  section, so "어떻게 돼가?" is answered from truth. Cancelled work emits no stale notices except failed/cancel_ack.
 *  OPEN: templated (deterministic) vs model-voiced (more coworker-like, one extra model call + Notice task back). */
export declare function renderNotice(kind: NoticeKind, facts: unknown): string;

/* ====================================================================================================
 * 5. Plugins out of core (examples; each is one definePlugin call)
 * ==================================================================================================== */

/** pulse: setInterval(checkEveryMs). for work of works(): if phaseOf active && now - signal.at > silenceAfterMs:
 *     ev = await probe(id); await check(id, observe(work, ev))   // reducer rate-limits via lastNoticeAt; no state of its own,
 *  so a restart needs no recovery: the decision is re-derived from the doc. */
export declare function pulse(): PluginRef;
/** consoleOpsLog: onEvent => JSON line. Format, location, retention are this plugin's business (UNDECIDED upstream). */
export declare function consoleOpsLog(): PluginRef;
/** sqliteTelemetry: returns a TelemetryContext for GatewayOptions.telemetry; not a plugin. NOTE: createSqliteTelemetry takes a DB handle, not a path. */
export declare function sqliteTelemetry(path: string): Promise<TelemetryContext>;
export declare function telegramSurface(o: { token: string }): PluginRef;

/* ====================================================================================================
 * 6. Telemetry / correlation attachment (single place, gateway.ts + applyWork)
 * ==================================================================================================== */
/** IDs (stable, in truth): messageId == Main requestId == origin.messageId; workId; rev; taskId (Relay/Notice); noticeId;
 *  Outbound.id == Main entryId. Reconstruct a flow by joining those from docs/audit entries WITHOUT any trace.
 *  Spans (content-free, IDs only): gateway.receive, gateway.deliver (core); event "work.transition" on the caller's span
 *  inside applyWork; Durable's own pi.durable.submit/phase + pi.ai.request via HarnessOptions.telemetry. Relay/Notice inherit
 *  the creator's stored trace carrier (TaskOptions.trace default), so hand-off -> relay -> notice -> result is one trace across
 *  restart. Metrics: gateway.receive.duration, gateway.egress.duration, gateway.transitions{to}, errors via span status.
 *  Core NEVER reads telemetry back; a trace can disappear without changing behavior. */
