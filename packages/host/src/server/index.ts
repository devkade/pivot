import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Models } from "@earendil-works/pi-ai";
import type { ImageLimits, ImageProcessor } from "@earendil-works/pi-durable/tools";
import { CoreError, type ConsoleCore, type ConversationRef } from "@pivot/core";
import { IMAGE_REQUEST_MAX_BYTES, WEBHOOK_BODY_BYTES, WEBHOOK_MAX_HEADERS, type EntryId, type WebhookAPI, type WebhookTrigger } from "@pivot/extension-api";
import { admit, allowed, type Door, type Headers } from "./admit.ts";
import { assetOf, assetReply, buildIdOf } from "./assets.ts";
import { handle, type HandleDeps, type ServerIdentity } from "./handle.ts";
import type { EntriesPanel } from "../panels/entries-panel.ts";
import type { InputPanel } from "../panels/input-panel.ts";
import type { ModelsPanel } from "../panels/models-panel.ts";
import { BOUNDS, parseRequest, statusOf, webhookRequest, type ApiError, type Request } from "./request.ts";
import { openStream, type OpenStream } from "./stream.ts";
import { mountWebhooks, type MountedWebhooks } from "./webhooks.ts";
import type { UsagePanel } from "../panels/usage-panel.ts";
import type { UpdateAction, UpdateReply } from "../panels/update-apply.ts";
import type { UpdateState } from "../panels/update-check.ts";

// The whole web tier behind one call: routing, admission, validation, the operations, SSE, the page and the push
// slot. No node:http type crosses out of this file.

// A browser's EventSource must see traffic while a conversation is quiet; the console's own interval, unchanged.
const HEARTBEAT_MS = 15_000;
const MAX_STREAMS_DEFAULT = 32;

export interface HostServerOptions {
  readonly images?: ImageProcessor;
  readonly imageLimits?: () => ImageLimits;
  // Main's absolute file references are confined to this instance's ticket tree. Absent: unavailable.
  readonly ticketFileRoot?: string;
  // Read at every request: Pivot reopens after a failed session, and this server outlives one open.
  readonly core: () => ConsoleCore | undefined;
  readonly generation?: number;
  readonly accepting?: () => boolean;
  readonly models: () => Models;
  readonly identity: ServerIdentity;
  // Where requests may arrive from, and what a person's Host header must name. A loopback door with port 0 learns the
  // port that was actually bound, so a caller that asked for an ephemeral port still gets the Host check.
  readonly door: Door;
  // 0 (the default) takes an ephemeral port; the started server reports the one actually bound.
  readonly port?: number;
  // Built from the composed `webhooks` table before the port opens: a path exists from the first accepted connection.
  readonly webhooks?: ReadonlyMap<string, WebhookAPI>;
  // Delivers a webhook route's Trigger under its own entry. Absent: a route that calls `emit` gets no emit at all.
  readonly emit?: (entry: EntryId, trigger: WebhookTrigger) => Promise<void>;
  // Live SSE streams at once; over it a follow answers 429. A count, never a duration.
  readonly maxStreams?: number;
  // Where the page's files are read from, per request, so an edit applies with no restart. Absent: no page.
  readonly staticDir?: string;
  // What GET /api/access reports beside the identity (the tailnet's state). Absent: off.
  readonly access?: () => unknown;
  // The Extensions panel (entries-panel.ts). Absent: GET/POST /api/entries answer `unavailable`.
  readonly entries?: EntriesPanel;
  // The Models view over the same settings file (models-panel.ts). Absent: GET/POST /api/models answer `unavailable`.
  readonly roles?: ModelsPanel;
  // The Input view over the same file (input-panel.ts). Absent: GET/POST /api/input answer `unavailable`.
  readonly input?: InputPanel;
  readonly usage?: UsagePanel;
  // What GET /api/update reports: this tree's stand against its update channel. Absent: the check is off, and the route
  // answers `unavailable`.
  readonly update?: () => Promise<UpdateState>;
  // What POST /api/update does: the apply behind the chip's button, then the restart a person chose (update-apply.ts).
  readonly updateAction?: (action: UpdateAction) => Promise<UpdateReply>;
  readonly log?: (line: string) => void;
}

export interface HostServer {
  readonly port: number;
  /** Every webhook path this server answers, in mount order. */
  readonly webhookPaths: readonly string[];
  replaceWebhooks(routes: MountedWebhooks): void;
  close(): Promise<void>;
}

function headersOf(req: IncomingMessage): Headers {
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(req.headers)) headers[name] = Array.isArray(value) ? value[0] : value;
  return headers;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body ?? null);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(json) });
  res.end(json);
}

const sendError = (res: ServerResponse, error: ApiError): void => void sendJson(res, statusOf(error.code), { error: error.code, message: error.message });

function faultOf(error: unknown): ApiError {
  if (error instanceof CoreError) return { code: error.code, message: error.message };
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string") return { code: code as ApiError["code"], message: error instanceof Error ? error.message : "error" };
  return { code: "internal", message: "internal error" };
}

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      if (size > maxBytes) return;
      size += chunk.length;
      if (size > maxBytes) {
        chunks.length = 0;
        // Drain without retaining bytes: destroying the socket here would hide the caller's invalid_input response.
        reject(new BodyTooLarge("request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function serveFollow(res: ServerResponse, opening: Promise<OpenStream>, release: () => void): Promise<void> {
  let heartbeat: NodeJS.Timeout | undefined;
  const stream = await opening.catch((error: unknown) => {
    // No watch was opened, but its reservation still needs to be released.
    release();
    throw error;
  });
  let done = false;
  const cleanup = (): void => {
    if (done) return;
    done = true;
    res.off("close", cleanup);
    release();
    clearInterval(heartbeat);
    void stream.stop().catch(() => undefined);
  };
  // The response tracks disconnects during the uncancellable open. Keep counting the watch until it settles.
  if (res.destroyed) return cleanup();
  res.once("close", cleanup);
  // Node buffers writeHead until the first write; flush the headers before the first heartbeat.
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders();
  heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
  stream.start({
    entries: (entries) => void res.write(`data: ${JSON.stringify({ type: "entries", entries })}\n\n`),
    partial: (partial) => void res.write(`data: ${JSON.stringify({ type: "partial", partial: partial ?? null })}\n\n`),
    activity: (activity) => void res.write(`data: ${JSON.stringify({ type: "activity", activity: activity ?? null })}\n\n`),
    block: (event) => void res.write(`data: ${JSON.stringify({ type: "block", block: event })}\n\n`),
    end: () => {
      cleanup();
      res.end();
    },
  });
}

export async function startHostServer(options: HostServerOptions): Promise<HostServer> {
  let mounted = mountWebhooks(options.webhooks ?? new Map());
  let door: Door = options.door;
  const maxStreams = options.maxStreams ?? MAX_STREAMS_DEFAULT;
  const log = options.log ?? ((): void => undefined);
  const deps: HandleDeps = {
    ...(options.ticketFileRoot === undefined ? {} : { ticketFileRoot: options.ticketFileRoot }),
    core: options.core,
    models: options.models,
    ...(options.images === undefined ? {} : { images: options.images }),
    ...(options.imageLimits === undefined ? {} : { imageLimits: options.imageLimits }),
    identity: options.identity,
    access: options.access ?? ((): unknown => ({ state: "off" })),
    ...(options.emit === undefined ? {} : { emit: options.emit }),
    ...(options.entries === undefined ? {} : { entries: options.entries }),
    ...(options.roles === undefined ? {} : { roles: options.roles }),
    ...(options.usage === undefined ? {} : { usage: options.usage }),
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.update === undefined ? {} : { update: options.update }),
    ...(options.updateAction === undefined ? {} : { updateAction: options.updateAction }),
  };
  let streams = 0;

  // The page names the bundle that came with it, as `/app.js?v=<digest>`: a console then knows which build it is
  // running from its own module URL, with no request and whatever its HTTP cache answers (`build.ts` in the console).
  const namedPage = async (dir: string, body: Buffer): Promise<Buffer> => {
    try {
      const id = buildIdOf(await readFile(join(dir, "app.js")));
      return Buffer.from(body.toString("utf8").replace(/(<script[^>]*\ssrc="\/app\.js)"/, `$1?v=${id}"`));
    } catch {
      return body;
    }
  };

  const serveAsset = async (req: IncomingMessage, res: ServerResponse, name: string): Promise<void> => {
    const asset = options.staticDir === undefined ? undefined : assetOf(name);
    if (asset === undefined) return sendError(res, { code: "not_found", message: "no such route" });
    try {
      const body = await readFile(join(options.staticDir!, asset.name));
      const page = asset.name === "index.html" ? await namedPage(options.staticDir!, body) : body;
      const reply = assetReply(asset, page, req.headers["if-none-match"]);
      res.writeHead(reply.status, reply.headers).end(reply.body);
    } catch {
      sendError(res, { code: "not_found", message: `no static file ${asset.name}` });
    }
  };

  const serveStream = async (res: ServerResponse, follow: { readonly conversation: ConversationRef; readonly after?: string; readonly blocks?: boolean }): Promise<void> => {
    const core = options.core();
    if (core === undefined) return sendError(res, { code: "unavailable", message: "Pivot is not open" });
    if (streams >= maxStreams) return sendError(res, { code: "too_many", message: "too many open streams" });
    // The slot is taken before the watch opens, so a follow that arrives during the await already counts it.
    streams += 1;
    await serveFollow(res, openStream(core, follow.conversation, follow.after, follow.blocks === true ? "blocks" : "partial"), () => { streams -= 1; });
  };

  const requestOf = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<Request | undefined> => {
    const method = req.method ?? "GET";
    const lookup = mounted.match(url.pathname);
    if (lookup !== undefined) {
      if (lookup.kind === "unmounted") {
        sendError(res, { code: "not_found", message: "no such route" });
        return undefined;
      }
      const { matched } = lookup;
      if (method !== "POST" && method !== "GET") {
        sendError(res, { code: "not_found", message: "no such route" });
        return undefined;
      }
      if (!matched.route.methods.includes(method)) {
        res.writeHead(405, { allow: matched.route.methods.join(", ") });
        res.end();
        return undefined;
      }
      const headers = headersOf(req);
      if (Object.keys(headers).length > WEBHOOK_MAX_HEADERS) {
        sendError(res, { code: "invalid_input", message: `a webhook carries at most ${WEBHOOK_MAX_HEADERS} headers` });
        return undefined;
      }
      const raw = await readBody(req, WEBHOOK_BODY_BYTES);
      const query: Record<string, string> = {};
      for (const [name, value] of url.searchParams) query[name] ??= value;
      return webhookRequest(matched, { method, query, headers, raw: new Uint8Array(raw) });
    }
    const body = method === "POST" ? await readBody(req, url.pathname === "/api/say" ? IMAGE_REQUEST_MAX_BYTES : BOUNDS.body) : undefined;
    let json: unknown;
    if (body !== undefined) {
      try {
        json = body.length === 0 ? {} : JSON.parse(body.toString("utf8"));
      } catch {
        sendError(res, { code: "invalid_input", message: "invalid JSON body" });
        return undefined;
      }
    }
    const parsed = parseRequest({ method, path: url.pathname, query: url.searchParams, ...(json === undefined ? {} : { body: json }) });
    if (!parsed.ok) {
      sendError(res, parsed.error);
      return undefined;
    }
    return parsed.request;
  };

  // Requests still owed an answer. A generation closing for the next one (the overlap swap) answers them before it
  // lets its sockets go; an SSE stream counts only until it is opened, because it never ends on its own.
  let owed = 0;
  let drained: (() => void) | undefined;
  const server: Server = createServer((req, res) => {
    owed += 1;
    let settled = false;
    const answered = (): void => {
      if (settled) return;
      settled = true;
      owed -= 1;
      if (owed === 0) drained?.();
    };
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        const admission = admit(headersOf(req), door);
        if (admission.kind === "refused") return void sendError(res, { code: "forbidden", message: admission.why });
        if (options.generation !== undefined) res.setHeader("x-pivot-generation", String(options.generation));
        if (options.accepting && !options.accepting() && !(req.method === "GET" && (url.pathname === "/api/health" || assetOf(url.pathname.slice(1))))) {
          res.setHeader("retry-after", "1");
          return void sendError(res, { code: "unavailable", message: "Pivot is handing over. Retry shortly." });
        }
        const request = await requestOf(req, res, url);
        if (request === undefined) return;
        const refusal = allowed(request, admission);
        if (refusal !== undefined) return void sendError(res, refusal);
        const reply = await handle(request, deps);
        if (reply.kind === "asset") return void (await serveAsset(req, res, reply.name));
        if (reply.kind === "stream") {
          answered();
          return void (await serveStream(res, reply));
        }
        sendJson(res, reply.status, reply.body);
      } catch (error) {
        if (res.headersSent) return void res.end();
        if (error instanceof BodyTooLarge) {
          res.setHeader("connection", "close");
          res.once("finish", () => req.destroy());
          return void sendError(res, { code: "invalid_input", message: "request body too large" });
        }
        sendError(res, faultOf(error));
      } finally {
        answered();
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  if (door.kind === "loopback" && door.port === 0) door = { kind: "loopback", port };
  log(`pivot server: http://127.0.0.1:${port}/`);

  return {
    port,
    get webhookPaths() { return mounted.paths; },
    replaceWebhooks(routes) { mounted = routes; },
    // Three steps, in this order: stop accepting; let go of the keep-alive sockets that owe nothing, so a client's
    // next request reaches the supervisor's hold queue instead of a server on its way out; answer what is still
    // owed. Only then are the rest destroyed, because a follow is a live SSE connection and `close` alone would wait
    // forever for a browser to disconnect it.
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      if (owed > 0) await new Promise<void>((resolve) => (drained = resolve));
      server.closeAllConnections();
      await closed;
    },
  };
}
