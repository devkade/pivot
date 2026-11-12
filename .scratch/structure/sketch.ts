// Candidate 2 — "attach points, not messengers": the surface, executor and server contracts for Pivot. Not compiled here
// (`.scratch/` is outside tsconfig). Shape: several extension kinds, one per attach point; the settings entry names which
// attach points it fills; a surface obtains a request path from a route table it declares before the port opens.
// Rationale, move order and the carry-over table: `rationale.md`.
//
// ── README (the next contributor reads this first) ────────────────────────────────
// The core holds what a model chooses. Everything else attaches at a named point, and each point is its own kind with
// its own contract test:
//   kind      the core calls it when...                     port?  owns
//   trigger   an outside event arrives                      no     cursor, receive
//   channel   a person must be answered                     no     ThreadDoc.channel
//   webhook      an outside system POSTs to us                 yes    /webhooks/<entryId><path>
//   executor  a Ticket's Assignment runs                    no     workDir, claim, progress
//   agent     a tool, a task, a prompt section, a subagent   no     Main's or an Executor's bundle
//   start / completion / stall (deferred)                             no     reserved: a place, no implementation
// One package declares one settings schema and may return several capabilities; the settings file binds them per entry:
//   "extensions": {
//     "discord":      { "package": "@pivot/messenger",    "provides": ["trigger","channel","webhook"], "settings": {…} },
//     "discord-work": { "package": "@pivot/messenger",    "provides": ["trigger","channel"],        "settings": {…} },
//     "github":       { "package": "@pivot/github",       "provides": ["webhook","trigger","channel"] },
//     "herdr":        { "package": "@pivot/executor-mux", "provides": ["executor"], "settings": { "maxSessions": 4 } }
//   }
// Identity is the entry id in every table, document and key: registry, ThreadDoc.channel, TriggerDoc.source, health
// namespace, Executor record, webhook path. The extension's own `name` stops being an identity; the package name never was
// one (it is the facet's name today, which is why a second entry of a package cannot boot at all).
// How events arrive is a separate axis from where they attach: the entry owns its listener. The Discord gateway and the
// agent-messenger SDK arrive in-process (the core calls `start`); a local socket is a listener the entry opens inside
// `start`, its path in its own settings; a remote webhook is the host's port (`webhook`); the page and a desktop app read
// through the same HTTP surface as the API. `receive` is the only way in for all four.
// The page and the API are one server: the supervisor holds the public port, the host child serves HTTP. A swap overlaps
// prepare (load, compose, bind) with the old generation still serving and still the only writer; see "Swap".
//
// ── Call site 1 — packages/host/src/compose.ts: one package, six tables, every one keyed by entry id ────
//
//   const c = composeFromConfig({ config, agentDir, clock, ticketWorkRoot: ticketWorkRoot(agentDir) })
//   c.triggers  // ReadonlyMap<EntryId, TriggerAPI>              c.channels  // ReadonlyMap<EntryId, ChannelAPI>
//   c.webhooks     // ReadonlyMap<EntryId, readonly WebhookRoute[]>     c.executors, c.agents, c.judges
//   // Facet name `${packageName}__${entryId}`: Chord refuses a name twice, so this is what lets two entries of one
//   // package boot; the table key is the entry id (compose.ts:107 keys by the package name today).
//
// ── Call site 2 — extensions/messenger/src/index.ts: one token, one listener, three capabilities ────
//
//   export default defineSurface({
//     settingsSchema: messengerSettings,
//     create(settings, services) {
//       const client = new DiscordClient(settings.token)              // one client serves both directions
//       return {
//         trigger: { start: (receive) => subscribe(client, receive, services), context: readEarlier(client) },
//         channel: { send, openThread, homeThread, attachable },
//         webhook:    [{ path: "/interactions", methods: ["POST"], trust: "public", handle: verifyDiscord(client) }],
//       }
//     },
//   })
//
//   // extensions/github/src/index.ts — pushed, no listener, a Funnel-eligible route (P5): verifyHmacGithub(request.raw,
//   //   request.headers["x-hub-signature-256"], settings.secret) is undefined -> 401; else request.emit?.(trigger) -> 202.
//
// ── Call site 3 — extensions/executor-mux/src/index.ts: panes, a claim file, a pane proven dead ────
//
//   return { executor: {
//     kind: "executor", description: "herdr panes running claude, codex or pi", maxSessions: settings.maxSessions,
//     async start(assignment, context) {
//       const claim = await context.claim.read(assignment.number)     // a restart: re-attach, never redo
//       if (claim) return paneAlive(paneName(assignment.ticketId)) ?? context.core.report(failed(assignment))
//       await spawnPane(paneName(assignment.ticketId), context.workDir, assignment.brief)
//     },
//     async stop(ticketId) { await killPane(paneName(ticketId)); await proveGone(paneName(ticketId)) },
//   } }
//
// ── Module map (the repo path each part belongs at) ───────────────────────────────
//  packages/extension-api/src/{entry,surface}.ts   NEW  EntryId, AttachPoint, SourceInstance, defineSurface,
//                                                ExtensionAPIs, TriggerAPI, ChannelAPI
//  packages/extension-api/src/{webhook,agent,judges}.ts NEW  WebhookRoute, WebhookRequest, VerifiedSender, verifyHmac, AgentAPI,
//                                                SubagentSpec, StartJudge, CompletionJudge, StallJudge (types only)
//  packages/extension-api/src/executor.ts   +    Evidence, TicketPath, Claim, ClaimStore, progress, maxSessions
//  packages/extension-api/src/{definition,context}.ts  +  create() -> ExtensionAPIs; HostServices gains ticketWorkRoot,
//                                                homeChannel, webhookUrl; ExecutorContext gains workDir, claim, progress
//  packages/extension-api/src/testing/      +    trigger-, channel-, webhook-, agent-contract (messenger-contract.ts,
//                                                452 lines / 22 cases, splits along these seams)
//  packages/host/src/config.ts              +    entry `provides`, entry-id charset, `home.channel`, executor limits
//  packages/host/src/compose.ts             +    six tables by entry id; facet name carries the entry
//  packages/host/src/server/{index,request,admit,handle,stream,assets,webhooks,read,source}.ts   NEW (from one-server)
//  packages/host/src/{proxy,supervisor,supervisor-cli,supervisor-protocol,migrate}.ts  +  prepare/go/release/reacquire,
//                                                hold queue, 3 x 503, identity rekey of stored rows
//  packages/core/src/{runtime,receive,reply,outbox,deliver,create-ticket,recovery,status,read,ids}.ts   +  entry-keyed
//  packages/core/src/{executor-sessions,agent-functions,start-judge,binding}.ts   NEW
//  Composer: a judge has one slot each, and two entries providing the same one is a settings error (exit 78),
//  so there is one decider per decision, never a race between two (grafted from candidate 1). Off means absent: none
//  configured leaves today's behaviour byte for byte, with a test per judge that says so.
//  packages/core/src/{docs,progress,executor-context,report,tools,source-cursors}.ts  +  fields, ClaimStore, bundles
//  scripts/check-deps.ts                    +    B3' one db opener, B11, B12, B13 period tools, B14 webhook prefix
//
import type { Extension } from "@earendil-works/pi-durable";
import type { Schema } from "@earendil-works/pi-schema";
import type {
  Assignment, CheckResult, Clock, Delivery, ExecutorAgentProfile, ExecutorConversation,
  Receive, Report, SendAttempt, SourceContext, StartResult, ThreadKey, TicketSnapshot, Trigger,
} from "@pivot/extension-api";
import type { ConsoleCore, ReadQuery, ReadResult } from "@pivot/core";
/** An executor entry: its API and, when it has one, its Durable extension. Sketch-only. */
interface ExecutorInstance { readonly extension: ExecutorAPI; readonly durable?: Extension }

/** What the server calls on the core: S10's entry points plus `setAgent` (e7d78c7). */
type ServerCore = ConsoleCore;

/** Pi's model registry, for /api/agents and for checking a model before `core.setAgent`. */
export interface ModelCatalogue {
  available(): Promise<readonly { provider: string; model: string; contextWindow: number; thinkingLevels: readonly string[]; cost: { input: number; output: number } }[]>;
  clampLevel(model: { provider: string; model: string }, level: string): string | undefined;
}
/** Shown at GET /api/access so a dev page is never mistaken for prod. */
export interface ServerIdentity {
  readonly instance: string;
  readonly home: string;
  readonly defaultHome: boolean;
}
/** The settings the host loads, as much of it as the composer reads (host/src/config.ts owns the real type). */
export interface LoadedConfig {
  readonly instance: string;
  readonly home: string;
  readonly entries: readonly { readonly entryId: string; readonly definition: unknown; readonly settings: unknown }[];
}

// ── packages/extension-api/src/entry.ts ───────────────────────────────────────────

declare const entryBrand: unique symbol;
/** A settings key: `^[a-z0-9][a-z0-9-]*$`, so it is safe in a Trigger ref, a health key and a URL path with no escaping. */
export type EntryId = string & { readonly [entryBrand]: true };
export function entryId(value: string): EntryId {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(value)) throw new TypeError("entry ids are lowercase letters, digits and dashes");
  return value as EntryId;
}
/** One list: the settings schema, the composer's tables and the contract tests derive from it. */
export const ATTACH_POINTS = ["trigger", "channel", "webhook", "executor", "agent"] as const;
export type AttachPoint = (typeof ATTACH_POINTS)[number];
/** Ticket ids derive from it, so a Trigger's source is stable across restarts. A deployment instance is settings, not identity. */
export interface SourceInstance {
  readonly entry: EntryId;
}

// ── packages/extension-api/src/surface.ts ─────────────────────────────────────────

/** Inbound. Resolves once listening; the same Trigger twice is harmless (the core dedupes by entry + triggerId). */
export interface TriggerAPI {
  readonly kind: "trigger";
  start(receive: Receive, context: SourceContext): Promise<StartResult>;
  /** Pure, synchronous, no I/O: the Threads the Trigger's text points at, first occurrence order. */
  references?(trigger: Trigger): readonly ThreadKey[];
  /** Reading earlier messages moves here from the fused messenger: a Thread question, not a sending one. */
  context?(threadKey: ThreadKey, options?: { readonly limit?: number }): Promise<readonly Trigger[]>;
}
/** Outbound. A surface with a trigger and no channel answers in the request itself. */
export interface ChannelAPI {
  readonly kind: "channel";
  send(threadKey: ThreadKey, text: string, messageId: string, attempt?: SendAttempt): Promise<"sent" | "gone">;
  openThread?(trigger: Trigger, title: string): Promise<ThreadKey>;
  /** Where this entry's notices go (a Watchdog's, a Ticket's with no Thread of its own). The entry owns the format. */
  homeThread(): ThreadKey;
  attachable?(threadKey: ThreadKey): boolean;
}
/** What `create` returns: only what the package implements. The entry's `provides` selects among them. */
export interface ExtensionAPIs {
  readonly trigger?: TriggerAPI;
  readonly channel?: ChannelAPI;
  readonly webhook?: readonly WebhookRoute[];
  readonly executor?: ExecutorAPI;
  readonly agent?: AgentAPI;
}
export interface SurfaceDefinition<S> {
  /** One schema per package: a token, a workspace or a base URL is shared by every attach point the entry binds. */
  readonly settingsSchema: Schema<S>;
  create(settings: S, services: HostServices): ExtensionAPIs;
  check?(settings: S, services: HostServices): Promise<readonly CheckResult[]>;
}
export function defineSurface<S>(definition: SurfaceDefinition<S>): SurfaceDefinition<S> {
  throw new Error("not implemented");
}

// ── packages/extension-api/src/webhook.ts  (the push slot: the extension authenticates, the host only admits) ────

/** The raw body a webhook may carry. A size, not a duration; 1 MiB, the operator socket's old frame cap (AGENTS.md). */
export const WEBHOOK_BODY_BYTES = 1_048_576;
/** Headers a webhook may carry. A count. */
export const WEBHOOK_MAX_HEADERS = 64;

declare const verifiedBrand: unique symbol;
/** Proof a sender was authenticated. Only `verifyHmac` mints one, so a 2xx from a public route cannot be written without a
 *  check (per encode-lessons-in-structure). */
export type VerifiedSender = { readonly [verifiedBrand]: true; readonly scheme: "hmac-sha256" | "shared-secret" };
export function verifyHmac(raw: Uint8Array, header: string | undefined, secret: string): VerifiedSender | undefined {
  throw new Error("not implemented"); // constant-time compare over `raw`, never over a re-serialized body
}
export interface WebhookRequest {
  readonly method: "POST" | "GET";
  /** The path after the namespace, e.g. "/issue". The host mounts it at `/webhooks/<entryId><path>`. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The bytes the sender signed. Parsed after verification, never before. */
  readonly raw: Uint8Array;
  /** Delivers a Trigger through the path a listener uses. Absent when the entry bound no `trigger`, so the composer refuses
   *  a route-only entry at settings time instead of at 3am (per boundary-discipline). */
  emit?: (trigger: Trigger) => Promise<void>;
}
interface RouteBase { readonly path: `/${string}`; readonly methods: readonly ("POST" | "GET")[] }
/** Reachable only from the door: loopback, or the tailnet allowlist. */
export interface DoorRoute extends RouteBase {
  readonly trust: "door";
  handle(request: WebhookRequest): Promise<{ readonly status: number; readonly body?: unknown }>;
}
/** Reachable wherever the door admits, Tailscale Funnel included (P5): the extension verifies its sender. */
export interface PublicRoute extends RouteBase {
  readonly trust: "public";
  handle(request: WebhookRequest): Promise<PublicReply>;
}
export type PublicReply =
  | { readonly status: 200 | 201 | 202 | 204; readonly verified: VerifiedSender; readonly body?: unknown }
  | { readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503; readonly body?: unknown };
export type WebhookRoute = DoorRoute | PublicRoute;

// ── packages/extension-api/src/executor.ts  (both implementations satisfy exactly these) ────

declare const pathBrand: unique symbol;
/** A file inside a Ticket's work directory. Only `ticketPath` mints one, so `../../.ssh` cannot be spelled. */
export type TicketPath = string & { readonly [pathBrand]: true };
export function ticketPath(ticketId: string, relative: string): TicketPath {
  throw new Error("not implemented"); // rejects absolute, "", "..", or anything normalizing outside the Ticket dir
}
/** P7's "evidence with a minimum form": a sentence a person can read, and optionally something they can open. */
export interface Evidence {
  readonly summary: string;
  readonly artifacts?: readonly TicketPath[];
  readonly command?: { readonly run: string; readonly result: string };
}
/** P6's claim file: written by the Executor, read after a restart (`<workDir>/claim.json`, one per Ticket), never in the
 *  db. `put` rejects a claim carrying neither an artifact nor a command. */
export interface Claim { readonly assignment: number; readonly evidence: Evidence; readonly at: number }
export interface ClaimStore {
  read(assignment: number): Promise<Claim | undefined>;
  put(claim: Claim): Promise<void>;
}
/** P7's "progress signal", distinct from "time since the last Report": monotonic, so a repeat changes nothing. */
export interface AssignmentProgress { readonly step: string; readonly detail?: string; readonly blocker?: string }
export interface ExecutorContext {
  readonly core: {
    report(report: Report): Promise<void>;
    progress(signal: AssignmentProgress): Promise<"relayed" | "throttled" | "ignored">;
  };
  /** P7's one work directory per Ticket: `<agentDir>/tickets/<ticketId>`, created before `start` for every Executor,
   *  profile or not. The only directory an Executor may write in; `ticketPath` is the only way to name a file. */
  readonly workDir: string;
  readonly ticketId: string; readonly claim: ClaimStore;
  /** Present only with `agentProfile`: the core runs the conversation and this is the way to drive it. */
  readonly conversation?: ExecutorConversation;
}
export interface ExecutorAPI {
  readonly kind: "executor";
  /** What it is good at, in a sentence. Main reads it to choose. An entry may override it. */
  readonly description: string;
  /** P7's count limit: Tickets live at once on this entry. Counted by the core, never by the extension. */
  readonly maxSessions: number;
  agentProfile?(assignment: Assignment): ExecutorAgentProfile;
  /** Resolves once running. A restart calls it again for the same Assignment: re-attach or report `failed`, never run twice. */
  start(assignment: Assignment, context: ExecutorContext): Promise<StartResult>;
  deliver(ticketId: string, input: string, context: ExecutorContext, delivery: Delivery): Promise<void>; // never injects into a busy pane: waits, and the same key runs once
  /** Resolves only when the work is gone (P6: the pane is dead). Throwing is a fault the core records and shows. */
  stop(ticketId: string, context: ExecutorContext): Promise<void>;
  /** Every open, after Recovery: kill what still matches this Executor's naming for a Ticket no longer open. Idempotent,
   *  because `stop` is best effort and a killed generation never ran it. */
  reconcile?(context: {
    readonly openTickets: readonly string[];
    workDirOf(ticketId: string): string;
  }): Promise<void>;
}

// ── packages/extension-api/src/agent.ts  (decision 7: a function is an entry; a period step may not leave the core) ────

export interface SubagentSpec {
  readonly name: string; readonly description: string;
  readonly tools: readonly string[];
  /** Tool rounds one child run may take. A count, never a duration. */
  readonly maxTurns: number;
}
export interface AgentAPI {
  readonly kind: "agent";
  /** Which Harness the contribution joins: Main's session, or an Executor's Ticket conversation. */
  readonly scope: "main" | "executor";
  /** A Durable extension: tools, tasks, prompt sections. pi-durable validates it; Pivot adds no shape (chord.ts). */
  readonly durable: Extension;
  /** `scope: "executor"` only (P8: a subagent lives inside an Executor), one level deep. */
  readonly subagents?: readonly SubagentSpec[];
}
/** Ids the core fills itself, so a Pivot with no `agent` entry behaves byte for byte as today. */
export const RESERVED_BUNDLES = { main: "main", executor: "executor" } as const;

// ── packages/extension-api/src/judges.ts  (a place, no implementation; absent = today's behaviour, unchanged) ────

export interface StartJudge {
  readonly kind: "start";
  /** Deterministic and synchronous, on every unaddressed Trigger: "maybe" means ask `judge`. The cheap rule runs first. */
  admit(trigger: Trigger): "no" | "maybe";
  /** May call a model, only after `admit` said "maybe". `defer` leaves the Trigger unstarted, as a filtered one is today. */
  judge(trigger: Trigger, context: { readonly open: readonly TicketSnapshot[]; readonly subscribed: boolean }): Promise<"start" | "drop" | "defer">;
}
/** An outside object a Ticket is tied to (the glossary's Followed Thread), stored on the Ticket, written once. */
export interface Binding { readonly entry: EntryId; readonly ref: string; readonly since: number }
/** Called only for a Ticket whose Thread carries a binding this entry made. It ends nothing: it answers. */
export interface CompletionJudge {
  readonly kind: "completion";
  observe(binding: Binding): Promise<CompletionVerdict>; // the core asks; the stop path is the only thing that ends
}
export type CompletionVerdict =
  | { readonly kind: "open" }
  | { readonly kind: "completed"; readonly evidence: Evidence }
  | { readonly kind: "unknown"; readonly why: string };
/** Between `detect.ts` and what it does: today a notice only, now a decision. The core still performs it, in its period. */
/** Deferred (structure 01, answer 6): its input moved to the outside Watchdog; open in .scratch/watchdog/spec.md. */
export interface StallJudge {
  readonly kind: "stall";
  decide(snapshot: StallSnapshot): Promise<StallAction>; // the core performs it: notice, or the stop it already has
}
/** P7's progress latch, not the latest Report's time: the one input detect.ts gains. */
export interface StallSnapshot extends TicketSnapshot { readonly lastProgressAt?: number }
export type StallAction =
  | { readonly kind: "notice" }
  | { readonly kind: "stop"; readonly reason: string }
  | { readonly kind: "retry"; readonly reason: string };

// ── packages/extension-api/src/definition.ts, context.ts  (what the host hands an entry) ────

export interface HostServices {
  readonly instance: string;
  readonly timeZone: string;
  readonly entryId: EntryId;
  readonly agentDir: string;
  /** `<agentDir>/tickets`. Handed to every entry because `ExecutorContext.workDir` derives from it (P7, paths.ts:27). */
  readonly ticketWorkRoot: string;
  /** The entry that answers for a new Thread when the starting surface has no channel (`home.channel`, else the only one). */
  homeChannel(): EntryId;
  readonly clock: Clock;
  /** The public base URL a webhook route lands on, for registering a webhook. Absent when the server is off. */
  readonly webhookUrl?: (entry: EntryId) => string;
}
export type PivotExtensionDefinition<S = unknown> = SurfaceDefinition<S> | ExecutorDefinition<S> | AgentDefinition<S>;
export interface ExecutorDefinition<S> {
  readonly settingsSchema: Schema<S>;
  create(settings: S, services: HostServices): { readonly extension: ExecutorAPI; readonly durable?: Extension };
  check?(settings: S, services: HostServices): Promise<readonly CheckResult[]>;
}
export interface AgentDefinition<S> {
  readonly settingsSchema: Schema<S>;
  create(settings: S, services: HostServices): AgentAPI;
}

// ── packages/host/src/config.ts, compose.ts ───────────────────────────────────────

export interface LoadedEntry {
  readonly entryId: EntryId;
  readonly packageName: string;
  /** Which of the package's attach points this entry binds. Naming one `create` did not return is exit 78. */
  readonly provides: readonly AttachPoint[];
  readonly settings: unknown;
  readonly description?: string;
}
export interface Composed {
  readonly triggers: ReadonlyMap<EntryId, TriggerAPI>;
  readonly channels: ReadonlyMap<EntryId, ChannelAPI>;
  readonly webhooks: ReadonlyMap<EntryId, readonly WebhookRoute[]>;
  readonly executors: ReadonlyMap<EntryId, ExecutorInstance>;
  readonly agents: ReadonlyMap<EntryId, AgentAPI>;
  readonly judges: { readonly start?: StartJudge; readonly completion?: CompletionJudge; readonly stall?: StallJudge };
  readonly homeChannel: EntryId | undefined;
}
export function composeFromConfig(input: {
  readonly config: Pick<LoadedConfig, "instance" | "entries" | "home"> & { readonly timeZone?: string };
  readonly agentDir: string;
  readonly clock?: Clock;
}): Composed {
  // TODO, in this order, because a reconcile and a Watchdog both read the result:
  //   1. create every entry once, in settings order; facet name `${packageName}__${entryId}`
  //   2. refuse a `provides` the instance lacks, and a `webhook` route on an entry with no `trigger` (exit 78, no value printed)
  //   3. homeChannel: `config.home.channel`, else the single channel entry, else undefined (a report, not a failure: a Pivot
  //      with no channel answers in Main)
  throw new Error("not implemented");
}

// ── packages/core/src/runtime.ts, {executor-sessions,progress,report}.ts, docs.ts ────

/** Replaces `rt.messenger(name)` (9 sites) and `options.messengers: readonly string[]` (one name doing two jobs). */
export interface Runtime {
  channel(entry: EntryId): ChannelAPI | undefined; // the answer to "who sends into this Thread"
  trigger(entry: EntryId): TriggerAPI | undefined;
}
/** P7's count limit, counted where the count lives: the open Tickets of one Executor entry. Over it the start phase leaves
 *  the Ticket open and retries on its next tick: no new period step, no failure. */
export function mayStart(live: number, limit: number): boolean {
  throw new Error("not implemented");
}
/** Every accepted progress moves the latch forward and never back, so a duplicate is a no-op (make-operations-idempotent). */
export function recordProgress(state: { lastProgressAt?: number }, at: number): { lastProgressAt?: number } {
  throw new Error("not implemented"); // lastProgressAt = Math.max(lastProgressAt ?? 0, at); set inside start and settle
}
/** The minimum form, checked where a Report enters (attention.ts), never by the Executor. */
export function checkEvidence(ticketId: string, evidence: Evidence): string | undefined {
  throw new Error("not implemented"); // an empty summary, or an artifact that is not this Ticket's
}
export interface ThreadDoc {
  /** The trigger entry that consumes this Thread and owns its cursor. */
  readonly entry: EntryId;
  /** The channel entry that answers in it; undefined for a surface that has no channel. */
  readonly channel?: EntryId;
  readonly threadKey: ThreadKey;
  readonly binding?: Binding;
}
/** Stored `extension: "discord"` becomes `entry: "discord-main"`. Resolution: the setting's key if it exists, else the
 *  single entry of that package; two entries and no key match is a question for the person, not a guess. */
export function resolveStoredIdentity(
  entries: readonly LoadedEntry[],
  stored: readonly string[],
): { readonly ok: true; readonly map: ReadonlyMap<string, EntryId> } | { readonly ok: false; readonly questions: readonly string[] } {
  throw new Error("not implemented");
}

// ── packages/host/src/server/{index,request,admit,webhooks,handle,read,assets,stream,source}.ts ────
//  Request is a tagged union parsed in one place (request.ts) from routes, methods and BOUNDS (text 100 000, id 200,
//  history 50, tickets 25, body 104 096). Two Records over its kinds, so a new route cannot forget either: `WRITES` says
//  whether it needs an Origin, and `AUTH` says who may call it -- "person" (loopback Host, or the tailnet allowlist) or
//  "push" (a webhook route, whose sender the extension proved). A Funnel door admits "push" only, so a person route is
//  refused there by the table rather than by three checks that could drift apart (grafted from candidate 3).
//  Reads are core plumbing, not a kind: the core never calls out to read, so a `read` capability would have no caller (the
//  mistake `threadContext` already is). One implementation, ReadQuery -> ReadResult, served here. OPEN: who owns it.
//  Static files are `packages/host/src/server/static/**`, read per request, so an edit applies with no swap and
//  classifyChange leaves them alone; the allowlist is the console's, moved as is (Object.hasOwn, 404 otherwise).

export interface HostServerOptions {
  /** Undefined from `prepared` until `go`: the port answers 503 unavailable and the page still renders. */
  readonly core: () => ServerCore | undefined;
  /** Built from `Composed.webhooks` before the port opens, so a webhook path exists from the first accepted connection. */
  readonly webhooks: ReadonlyMap<EntryId, readonly WebhookRoute[]>;
  readonly models: ModelCatalogue;
  readonly identity: ServerIdentity;
  readonly door: Door; // loopback | tailnet | funnel, one statement (admit.ts)
  readonly maxStreams?: number;
}
export interface HostServer {
  readonly port: number;
  /** `go`: the core opened. Nothing else changes; every request already answers `unavailable`. */
  attach(core: () => ServerCore | undefined): void;
  close(): Promise<void>;
}
/** Binds `127.0.0.1:0` and touches no database: this is what makes P9's overlap legal under one writer. */
export function startHostServer(options: HostServerOptions): Promise<HostServer> {
  throw new Error("not implemented");
}
/** `/webhooks/${entry}<route.path>`, refusing a duplicate path on one entry. The prefix is spelled here only (B14). */
export declare function mountWebhooks(webhooks: HostServerOptions["webhooks"]): { routes(entry: EntryId): readonly WebhookRoute[] };
/** Loopback Host on every route, Origin on writes, the tailnet allowlist except on a `public` webhook, and Funnel (P5) only for
 *  `/webhooks/<entryId>` whose route says `trust: "public"`. One function: one statement of the matrix. */
export type Admission =
  | { readonly kind: "refused"; readonly why: string }
  | { readonly kind: "local"; readonly originOk: boolean }
  | { readonly kind: "tailnet"; readonly login: string; readonly originOk: boolean };

/** Where a request arrives from. `funnel` exists only when Tailscale Funnel published this port; it admits push only. */
export type Door =
  | { readonly kind: "loopback"; readonly port: number }
  | { readonly kind: "tailnet"; readonly port: number; readonly dns: string; readonly allow: readonly string[] }
  | { readonly kind: "funnel"; readonly dns: string };
export declare function admit(headers: Readonly<Record<string, string | undefined>>, door: Door): Admission;
export declare function readOf(core: ServerCore): (query: ReadQuery) => Promise<unknown>;

// ── packages/host/src/{supervisor-protocol,supervisor,proxy}.ts ───────────────────

/** P9's overlap in six child messages. Every child message is a statement of fact and applies twice without changing anything. */
export type ChildMessage =
  | { readonly type: "prepared"; readonly port: number }
  | { readonly type: "ready" }
  | { readonly type: "applied"; readonly changeId: string; readonly ok: boolean; readonly error?: string }
  | { readonly type: "released" }
  | { readonly type: "failed"; readonly error: string }
  | { readonly type: "reload-result"; readonly id: number; readonly outcome: "reloaded" | "restart" | "failed" };
export type SupervisorMessage =
  | { readonly type: "apply"; readonly changeId: string }
  | { readonly type: "go" }
  | { readonly type: "release" }
  | { readonly type: "reacquire"; readonly error: string }
  | { readonly type: "exit" };
export interface PortProxy {
  readonly port: number;
  activate(upstreamPort: number): void;
  hold(): void;
  stall(why: Stall): void;
  close(): Promise<void>;
}
/** Three constant answers written by the proxy: a held request is not an error, a refused connection is not an answer. */
export type Stall = { readonly kind: "restarting" } | { readonly kind: "disabled" } | { readonly kind: "failed"; readonly diagnostics: string };
export declare function createPortProxy(options: {
  readonly port: number;
  readonly maxPending?: number;
  log(line: string): void;
}): Promise<PortProxy>;
/**
 * The swap (P9 + P10), when `classifyChange` says core:
 *   gate -> spawn next -> next: prepared{port}     (config loaded, composed, port bound; database untouched)
 *        -> old: apply{changeId} -> old: applied    (the old watcher records the change it applied: one apply per change)
 *        -> proxy.hold() -> old: release            (stop accepting; the old child is still the only writer)
 *        -> old: released -> next: go               (the old handle is closed; the next child opens the database)
 *        -> next: ready -> proxy.activate(port) -> flush -> old: exit
 *   Fail before `released`: kill next, the old keeps serving, the change is not applied. Fail after: next: reacquire{error}
 *   (the old child reopens and re-binds) then activate(old.port); if it cannot, stall(failed, diagnostics) and no child
 *   runs at all: the state ultimate shows a crash page in.
 */
/** The host child as the supervisor sees it: an IPC channel, a kill, and the fact that it is gone. */
export interface ChildProcess {
  send(message: { readonly type: "reload-extensions"; readonly id: number }): void;
  kill(signal: NodeJS.Signals): void;
  readonly exited: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  onMessage(listener: (message: ChildMessage) => void): void;
  stderrTail(): string;
}
export interface Supervisor {
  start(): void;
  changed(path: string): void;
  stop(): Promise<void>;
  signal(signal: NodeJS.Signals): void;
  idle(): Promise<void>;
}
export declare function createSupervisor(deps: {
  spawn(): ChildProcess;
  gate(): Promise<{ readonly ok: boolean; readonly output: string }>;
  paused(): boolean;
  delay(ms: number): Promise<void>;
  readonly proxy: Pick<PortProxy, "activate" | "hold" | "stall" | "port">;
  log(line: string): void;
}): Supervisor;

// ── packages/host/src/migrate.ts  (P3: stored rows, rewritten while the host is stopped) ────

export function migrateIdentity(db: Storage, entries: readonly LoadedEntry[]): Promise<{
  readonly threads: number;
  readonly triggers: number;
  readonly tickets: number;
  readonly cursors: number;
}> {
  // TODO one transaction, idempotent (a second run finds nothing to rewrite):
  //   1. collect every distinct stored extension string from threads, triggers, tickets and source cursors
  //   2. resolveStoredIdentity; an unanswered question stops the migration before any write
  //   3. threads: extension -> channel, entry <- the Thread's trigger source (a Thread outlives its trigger: keep it)
  //   4. triggers and tickets: source {extension, instance} -> { entry }
  //   5. cursors: rekey by entry only, so no catch-up storm. Ticket ids are stored and never recomputed: opaque keys.
  throw new Error("not implemented");
}

// ── scripts/check-deps.ts  (a decision that must keep holding becomes a check) ────
//  B3'  exactly one file opens the database (node:sqlite, openNodeSqliteStorage, STORAGE_PATH): the host's storage module.
//  B11  the literal "operator" as a source id lives in one file, packages/host/src/server/source.ts.
//  B12  supervisor.ts, supervisor-cli.ts, supervisor-protocol.ts and proxy.ts import only node:* and each other.
//  B13  the period tool names (create_ticket, report, progress, stop, retry, deliver) appear only under packages/core/src:
//       an `agent` entry cannot move a period step into an extension.
//  B14  the string "/webhooks/" appears only in packages/host/src/server/webhooks.ts.
export type Rule = "B1" | "B2" | "B3'" | "B10" | "B11" | "B12" | "B13" | "B14";
