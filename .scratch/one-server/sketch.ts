// One server for Pivot: the synthesized sketch (architect, Phase B). Not compiled by the repo (`.scratch/` is outside
// tsconfig); `node_modules/.bin/tsc --noEmit -p .scratch/one-server/tsconfig.json` type-checks it against @pivot/core.
// Base: candidate 1 (byte proxy, deep host server, no hub). Grafts: candidate 2 (constant stall answers, exhaustive
// write flag), candidate 3 (domain first, typed Door), and main's console work (e7d78c7: deliver, agent settings).
//
// =============================================================================
// README (what the next contributor reads first)
// =============================================================================
//
// Pivot serves one HTTP surface on one public port.
//
//   launchd -> supervisor-cli.ts   binds 127.0.0.1:<server.port>, never opens the database, never imports @pivot/core
//              |  fork + IPC
//              v
//              main.ts             opens pivot.sqlite (the only writer), binds 127.0.0.1:0, serves the API, the SSE
//                                  stream and the web UI, and tells the supervisor its port in `ready`
//
// The supervisor is a byte proxy: it pipes to whichever host generation said `ready`, and holds connections while none
// has. It reads a request head only when it has nothing to route to and must answer with a constant 503 (restarting,
// disabled, or the diagnostics after three failed boots). It knows no route, no auth rule and no static file, so a change
// to the API never touches the one process only a person restarts.
//
// One request surface. packages/host/src/operator/ (the Unix socket) and packages/console/ are deleted, not kept beside.
//
//   GET  /                                  the web UI
//   GET  /api/access | /api/health | /api/tickets | /api/tickets/:id | /api/history | /api/agents | /api/agent
//   GET  /api/follow?conversation=main      SSE
//   POST /api/say                           to Main (the only write before e7d78c7)
//   POST /api/deliver                       straight into a Ticket's Executor (receive's deliverTo)
//   POST /api/agent                         a conversation's model and thinking level (core.setAgent)
//
// Auth is the console's, unchanged: loopback Host on every route, Origin on writes, a tailnet request admitted only by
// tailscale-user-login against the allowlist. No token.
//
// =============================================================================
// Call site 1: packages/host/src/assemble.ts starts the server where it started the operator socket.
// =============================================================================
//
//   const server = config.server.enabled
//     ? await startHostServer({ core: () => current?.core, models, identity, door: await doorOf(config.server), log })
//     : undefined;
//   send({ type: "ready", listenPort: server?.port ?? null });   // null: no server, the supervisor answers "disabled"
//   // close(): await server?.close() before current?.close(), as operator?.close() does today.
//
// Call site 2: packages/host/src/supervisor-cli.ts owns the port.
//
//   const proxy = await createPortProxy({ port: publicPortFromSettings(CONFIG_PATH), log, logError });
//   const supervisor = createSupervisor({ spawn: spawnMain, gate, paused, delay, log, logError, proxy });
//
// Call site 3: a script or the CLI (.scratch/cli/issues/03, 04) speaks HTTP, not frames.
//
//   const res = await fetch("http://127.0.0.1:4780/api/deliver", {
//     method: "POST",
//     headers: { "content-type": "application/json", origin: "http://127.0.0.1:4780" },
//     body: JSON.stringify({ ticketId, text: "use port 8080", clientMessageId: crypto.randomUUID() }),
//   });
//   // 503: Pivot is swapping; retrying with the same clientMessageId is a duplicate, and the duplicate completes it.
//
// Call site 4: the browser keeps its reconnect protocol (static/app.js, b382c0d) unchanged; it now also covers a swap.
//
//   merge(await getJson(`/api/history?conversation=${c}&limit=50`));   // by entry id
//   const es = new EventSource(`/api/follow?conversation=${c}&after=${newestId}`);
//   es.onerror = () => setTimeout(reopen, 2000);
//
// =============================================================================
// Module map
// =============================================================================
//   packages/host/src/proxy.ts                NEW  node:net only. The public port, the hold queue, the 503s.
//   packages/host/src/supervisor.ts           +    tells the proxy which generation is live, or why none is.
//   packages/host/src/supervisor-protocol.ts  +    `ready` carries the child's listen port.
//   packages/host/src/supervisor-cli.ts       +    reads `server.port`, creates the proxy.
//   packages/host/src/server/index.ts         NEW  the only public surface: startHostServer.
//   packages/host/src/server/request.ts       NEW  pure: raw request -> Request | ApiError. Every bound.
//   packages/host/src/server/admit.ts         NEW  pure: headers + Door -> Admission.
//   packages/host/src/server/handle.ts        NEW  Request + core -> Reply. Moved out of operator/services.ts first.
//   packages/host/src/server/stream.ts        NEW  SSE framing over one core watch per stream.
//   packages/host/src/server/assets.ts        NEW  the static allowlist (from console/server.ts).
//   packages/host/src/server/source.ts        NEW  the one place the stored source ids are named.
//   packages/host/src/server/tailnet.ts, static/   MOVED from packages/console/src/.
//   DELETED: packages/host/src/operator/, packages/console/, launchd/ai.pivot.console.plist.in, deploy.sh's console step.

import type { ConsoleCore, ConversationEntry, ConversationRef, CoreErrorCode, TicketStatus } from "@pivot/core";

/** What the server calls on the core: S10's entry points plus setAgent (e7d78c7). */
type ServerCore = ConsoleCore;

// =============================================================================
// packages/host/src/supervisor-protocol.ts
// =============================================================================

/**
 * Child to supervisor. `ready` already fires on every core open (a reopen after a failed session sends it again), so it
 * is a statement of fact, not an event: applying the same `ready` twice changes nothing (per make-operations-idempotent).
 * `listenPort` is bound after the first core open, so a child the proxy routes to always has the database open.
 * `null`: this generation serves nothing (`server.enabled: false`); the proxy answers the constant "disabled" 503.
 */
export type ChildMessage = { readonly type: "ready"; readonly listenPort: number | null } | ReloadResult;

export interface ReloadResult {
  readonly type: "reload-result";
  readonly id: number;
  readonly outcome: "reloaded" | "restart" | "failed";
  readonly detail?: string;
}

// =============================================================================
// packages/host/src/proxy.ts  (node:net and nothing else; check-deps B12)
// =============================================================================

/**
 * Why nothing is routed. Each answer is a constant written by the proxy (graft from candidate 2), so a held tab's 2 s
 * retry lands on a sentence, never on a refused connection, and the proxy imports nothing that changes often.
 */
export type Stall =
  | { readonly kind: "restarting" }
  | { readonly kind: "disabled" }
  | { readonly kind: "failed"; readonly diagnostics: string };

export interface PortProxy {
  /** The port actually bound. It never changes while the process lives; a new `server.port` needs a human restart. */
  readonly port: number;
  /** Route queued and new connections to this loopback port. Idempotent for the live port. */
  activate(upstreamPort: number): void;
  /** Queue new connections: a generation is stopping or starting. Over `maxPending` the oldest gets the restarting 503. */
  hold(): void;
  /** Answer queued and new connections with this constant 503 until `activate`. */
  stall(why: Stall): void;
  close(): Promise<void>;
}

export interface PortProxyOptions {
  readonly port: number;
  /** Connections held while no generation listens. A count, never a duration (AGENTS.md). Default 64. */
  readonly maxPending?: number;
  readonly log: (line: string) => void;
  readonly logError: (line: string) => void;
}

/** Binds 127.0.0.1:port; EADDRINUSE throws naming `server.port` and the settings path (carry-over 14). */
export async function createPortProxy(options: PortProxyOptions): Promise<PortProxy> {
  // TODO
  //   state: route: { kind: "up", port } | { kind: "held" } | Stall; pending: Socket[]
  //   connection(socket):
  //     up      -> connect(port); pipe both ways; destroy each on the other's close (ultimate bin/ultimate.ts:121-130)
  //     held    -> socket.pause(); pending.push(socket); past maxPending answer the oldest restarting 503
  //     a Stall -> read the head (cap 16 KiB), answer the constant 503 (HTML for a loopback browser, empty otherwise), end
  //   activate(p) / stall(w): set route, then pass every pending socket to connection() again.
  void options;
  throw new Error("not implemented");
}

// =============================================================================
// packages/host/src/supervisor.ts  (the state machine keeps owning when; the proxy owns how)
// =============================================================================

export interface SupervisorDeps {
  spawn(): ChildProcess;
  gate(): Promise<{ readonly ok: boolean; readonly output: string }>;
  paused(): boolean;
  delay(ms: number): Promise<void>;
  log(line: string): void;
  logError(line: string): void;
  /** The state machine owns no socket, so its tests stay pure: a fake proxy records the calls. */
  readonly proxy: Pick<PortProxy, "activate" | "hold" | "stall" | "port">;
}

export interface ChildProcess {
  send(message: { readonly type: "reload-extensions"; readonly id: number }): void;
  kill(signal: NodeJS.Signals): void;
  readonly exited: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  onMessage(listener: (message: ChildMessage) => void): void;
  /** The last lines the child wrote to stderr, for the failed 503. */
  stderrTail(): string;
}

/**
 * Unchanged except at four points:
 *   launch()          -> on `ready`: listenPort ? proxy.activate(listenPort) : proxy.stall({ kind: "disabled" })
 *   stopChild()       -> proxy.hold() BEFORE SIGTERM, so a request arriving mid-stop queues instead of reaching a closing child
 *   crash, backoff    -> proxy.hold(); the queue rides through the 1/2/4 s restarts
 *   waitingForChange  -> proxy.stall({ kind: "failed", diagnostics: child.stderrTail() })
 * The swap stays stop-then-start. A host generation listens only after it opened pivot.sqlite, and two open generations
 * would be two writers, so ultimate's prepare-then-release overlap is not available; the queue covers the gap instead.
 */
export declare function createSupervisor(deps: SupervisorDeps): Supervisor;
export interface Supervisor {
  start(): void;
  changed(path: string): void;
  stop(): Promise<void>;
  signal(signal: NodeJS.Signals): void;
  idle(): Promise<void>;
}

/** `packages/host/src/server/static/**` -> undefined (read per request, so an edit applies with no swap); the rest of
 *  `server/` -> "core". `packages/console/` disappears with the package. */
export declare function classifyChange(path: string): "extension" | "core" | undefined;

// =============================================================================
// packages/host/src/server/index.ts  (the whole public surface of the web tier)
// =============================================================================

export interface HostServerOptions {
  /** Read at every request: Pivot reopens after a failed session (assemble.ts). Undefined -> 503 unavailable. */
  readonly core: () => ServerCore | undefined;
  /** Pi's model registry, for /api/agents and for checking a model before core.setAgent (main's agent.configure). */
  readonly models: ModelCatalogue;
  readonly identity: ServerIdentity;
  readonly door: Door;
  /** Live SSE streams at once. A count (AGENTS.md). Over it: 429 too_many. Default 32. */
  readonly maxStreams?: number;
  readonly log?: (line: string) => void;
}

export interface ModelCatalogue {
  available(): Promise<readonly CatalogueItem[]>;
  /** The level this model accepts closest to the one asked; undefined for a model the registry does not know. */
  clampLevel(model: ModelRef, level: string): string | undefined;
}
export interface ModelRef {
  readonly provider: string;
  readonly model: string;
}
export interface CatalogueItem extends ModelRef {
  readonly contextWindow: number;
  readonly thinkingLevels: readonly string[];
  readonly cost: { readonly input: number; readonly output: number };
}

/** Shown at GET /api/access so a dev page is never mistaken for prod (docs/environments.md). */
export interface ServerIdentity {
  readonly instance: string;
  readonly home: string;
  readonly defaultHome: boolean;
}

export interface HostServer {
  /** The ephemeral loopback port this generation listens on; sent to the supervisor in `ready`. */
  readonly port: number;
  close(): Promise<void>;
}

/**
 * The entire web tier behind one call: routing, admission, validation, the operations, SSE, the static page and the
 * tailnet. No node:http type, route type or wire type crosses this boundary (per boundary-discipline).
 */
export declare function startHostServer(options: HostServerOptions): Promise<HostServer>;

// =============================================================================
// packages/host/src/server/admit.ts  (pure; graft from candidate 3: the Door decides what can be admitted)
// =============================================================================

/**
 * Where requests can come from. `tailnet` exists only when Tailscale Serve published this port, so a forwarded request on
 * a local-only door has nothing to match and is refused by the type, not by `authority` happening to be undefined.
 */
export type Door =
  | { readonly kind: "local"; readonly publicPort: number }
  | {
      readonly kind: "tailnet";
      readonly publicPort: number;
      readonly authority: { readonly dns: string; readonly port: number };
      readonly allow: readonly string[];
    };

/** A login exists only after the allowlist matched, so holding one is the proof (per type-system-discipline). */
export type Admission =
  | { readonly kind: "refused"; readonly why: string }
  | { readonly kind: "local"; readonly originOk: boolean }
  | { readonly kind: "tailnet"; readonly login: string; readonly originOk: boolean };

/** The single statement of the auth matrix (carry-over 9). `originOk` matters only for a write. */
export declare function admit(headers: Readonly<Record<string, string | string[] | undefined>>, door: Door): Admission;

// =============================================================================
// packages/host/src/server/request.ts  (pure: the only parser)
// =============================================================================

export type Request =
  | { readonly kind: "asset"; readonly name: string }
  | { readonly kind: "access" }
  | { readonly kind: "health" }
  | { readonly kind: "tickets"; readonly status?: readonly TicketStatus[]; readonly cursor?: string; readonly limit?: number }
  | { readonly kind: "ticket"; readonly ticketId: string }
  | { readonly kind: "tasks" }
  | { readonly kind: "history"; readonly conversation: ConversationRef; readonly before?: string; readonly limit?: number }
  | { readonly kind: "follow"; readonly conversation: ConversationRef; readonly after?: string }
  | { readonly kind: "agents" }
  | { readonly kind: "agent"; readonly conversation: ConversationRef }
  | { readonly kind: "say"; readonly text: string; readonly clientMessageId: string; readonly ticketId?: string }
  | { readonly kind: "deliver"; readonly ticketId: string; readonly text: string; readonly clientMessageId: string }
  | {
      readonly kind: "configure";
      readonly conversation: ConversationRef;
      readonly model?: ModelRef | null;
      readonly thinkingLevel?: string | null;
    };

/**
 * Whether a request writes, for every kind. A `Record` over the union, so a new kind without a flag fails to compile
 * (graft from candidates 2 and 3: a route cannot forget admission's Origin check). One table, nothing to hand-sync.
 */
export declare const WRITES: { readonly [K in Request["kind"]]: boolean };

export interface RawRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  /** Already bounded by the shell (BOUNDS.body) before it gets here. */
  readonly body?: unknown;
}

export type Parsed = { readonly ok: true; readonly request: Request } | { readonly ok: false; readonly error: ApiError };

/** Every bound lives here and nowhere else (carry-over 13); past this function the server trusts its types. */
export declare const BOUNDS: { readonly text: 100_000; readonly id: 200; readonly history: 50; readonly tickets: 25; readonly body: 104_096 };
export declare function parseRequest(raw: RawRequest): Parsed;

// =============================================================================
// packages/host/src/server/handle.ts  (the operations, straight onto the core API)
// =============================================================================

/** The socket's frame codes (bad_frame, hello_*, unsupported_version, duplicate_id, response_too_large,
 *  update_too_large, unknown_service, unknown_member, cancelled) die with the socket. */
export type ApiErrorCode = CoreErrorCode | "not_found" | "forbidden" | "too_many" | "internal";
export interface ApiError {
  readonly code: ApiErrorCode;
  readonly message: string;
}

/** invalid_input 400, forbidden 403, unknown_ticket/not_found 404, trigger_owned/ticket_stopped 409, too_many 429,
 *  unavailable 503, internal 500. One function, so a code maps to one status. */
export declare function statusOf(code: ApiErrorCode): number;

export type Reply =
  | { readonly kind: "json"; readonly status: number; readonly body: unknown }
  | { readonly kind: "asset"; readonly name: string; readonly contentType: string }
  /** The shell opens the stream; `handle` decides nothing about SSE framing. */
  | { readonly kind: "stream"; readonly conversation: ConversationRef; readonly after?: string };

export interface HandleDeps {
  readonly core: () => ServerCore | undefined;
  readonly models: ModelCatalogue;
  readonly identity: ServerIdentity;
  readonly access: () => unknown;
  readonly instance: string;
  readonly now?: () => number;
}

/**
 * One function, one switch over Request. Moved out of operator/services.ts BEFORE anything else changes, with the socket
 * still serving through it (graft from candidate 3: domain first, so step 1 is verified by today's tests unchanged).
 * Reads commit nothing (carry-over 3). `core()` undefined throws `unavailable` (carry-over 4).
 */
export declare function handle(request: Request, deps: HandleDeps): Promise<Reply>;

// TODO handle(say): the home thread, or the Ticket's start thread when `ticketId` names a Ticket the user started
//   (isUserSource(view.start.source.extension)); core.receive({ source: { extension: USER_SOURCE, ... }, triggerId:
//   clientMessageId, addressed: true, ... }). The triggerId makes a retried POST a duplicate (make-operations-idempotent).
// TODO handle(deliver): any Ticket (unlike say); core.receive(trigger on the Ticket's start thread, { deliverTo: ticketId }).
//   A retry after a crash between the hand-over commit and `deliver` is a duplicate, and the duplicate path completes it.
// TODO handle(configure): reject a model the catalogue does not know; clamp the level to the effective model; core.setAgent.

// =============================================================================
// packages/host/src/server/source.ts  (the only file allowed to name the stored ids; check-deps B11)
// =============================================================================

/** What new Triggers, Tickets and Threads are written with. "operator" retires from code here. */
export const USER_SOURCE = "user";

/**
 * What is already stored: TriggerDoc.source, Ticket.source, ThreadDoc.extension and SourceCursor rows written before this
 * change say "operator". The host may not write Pivot's documents (check-deps B9), so they are read through this alias
 * rather than rewritten. OPEN: a core-side one-time migration instead (candidate 2's shape) would leave one spelling.
 */
export const USER_SOURCE_IDS: readonly string[] = [USER_SOURCE, "operator"];
export declare function isUserSource(extension: string): boolean;

/** The home thread key. OPEN: keep the stored `operator:home` (the conversation stays one ThreadDoc) or rename it. */
export declare function homeThreadKey(): string;

// =============================================================================
// packages/host/src/server/stream.ts  (SSE; carry-overs 5, 6 and 8)
// =============================================================================

export interface StreamSink {
  /** One `data: {"type":"entries","entries":[...]}` frame, at most 10 entries each. */
  entries(entries: readonly ConversationEntry[]): void;
  /** `: ping` every 15 s, as the console did. */
  ping(): void;
  end(reason: "closed" | "cancelled"): void;
}

/**
 * One core watch per open stream. The console's Hub ref-counted one subscription per conversation to share one Unix
 * socket; in process there is no socket to share, so the hub is deleted, not ported (per subtract-before-you-add).
 * The cost is one watchEntries per open tab, bounded by `maxStreams`.
 */
export declare function openStream(
  core: ServerCore,
  conversation: ConversationRef,
  after: string | undefined,
  sink: StreamSink,
): Promise<{ stop(): Promise<void> }>;

// =============================================================================
// packages/host/src/server/assets.ts
// =============================================================================

/** The allowlist, moved as is: Object.hasOwn, 404 for /server.ts and /../package.json (carry-over 10). */
export declare function assetOf(pathname: string): { readonly name: string; readonly contentType: string } | undefined;

// =============================================================================
// packages/host/src/config.ts  (settings)
// =============================================================================

/**
 * `server` replaces `operator` and `console`; migrate.ts moves the keys in place, as it moved `plugins`:
 *   operator.enabled -> server.enabled (default true)   console.port -> server.port (default 4780, per home)
 *   console.tailscale.* -> server.tailscale.*
 * They become host keys: a change to them restarts Pivot now (why.md "Change").
 */
export interface ServerConfig {
  readonly enabled: boolean;
  readonly port: number;
  readonly tailscale: { readonly enabled: boolean; readonly allow?: readonly string[] };
}

/**
 * The supervisor's one read of the settings file: the single field it binds. A missing or malformed file yields the
 * default; the child still exits 78 with the real message, so there is one validator for the settings.
 */
export declare function publicPortFromSettings(configPath: string): number;

// =============================================================================
// scripts/check-deps.ts
// =============================================================================

/**
 * B3 named packages/console/src and dies with it. Three derived rules replace and extend it:
 *   B3'  one writer: the files naming node:sqlite, openNodeSqliteStorage or STORAGE_PATH are exactly one, the storage
 *        module the host boots from. Zero or two both fail.
 *   B11  one name: the literal "operator" as a source id appears only in packages/host/src/server/source.ts.
 *   B12  small supervisor: supervisor.ts, supervisor-cli.ts, supervisor-protocol.ts and proxy.ts import only node:* and
 *        each other (publicPortFromSettings is the one config read, written with node:fs inside supervisor-cli.ts).
 */
export type Rule = "B1" | "B2" | "B3" | "B4" | "B5" | "B6" | "B7" | "B9" | "B10" | "B11" | "B12";
