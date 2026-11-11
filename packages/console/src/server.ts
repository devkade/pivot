import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONSOLE_PORT, OperatorCallError, type AgentCatalogueResult, type AgentConfigureResult, type AgentSettingsResult, type ChatDeliverResult, type ChatSayResult } from "@pivot/host";
import { Hub, type ConversationRef } from "./hub.ts";
import type { ConsoleIdentity } from "./identity.ts";
import { admitRemote, proxied, startTailnet, type TailnetAuthority, type TailnetStatus } from "./tailnet.ts";

// Only a test that does not care about identity omits it; main.ts always passes the one it resolved from config.json.
const FALLBACK_IDENTITY: ConsoleIdentity = { instance: "", home: "", defaultHome: true };

const STATIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "static");
const TEXT_MAX = 100_000;
const ID_MAX = 200;
const HISTORY_LIMIT_MAX = 50;
const TICKETS_LIMIT_MAX = 25;
const SAY_BODY_MAX = TEXT_MAX + 4096;
const AGENT_BODY_MAX = 4096;
const HEARTBEAT_MS = 15_000;

export interface ConsoleServerOptions {
  readonly socketPath: string;
  // 0 picks an ephemeral port; the started server reports the one actually bound.
  readonly port?: number;
  readonly log?: (line: string) => void;
  // Publishes the console on the operator's Tailscale tailnet (see tailnet.ts). Off by default.
  readonly tailscale?: boolean;
  // Overrides the default tailnet allowlist (the machine owner's Tailscale login).
  readonly allow?: readonly string[];
  readonly identity?: ConsoleIdentity;
}

export interface ConsoleServer {
  readonly port: number;
  close(): Promise<void>;
}

type SseEvent = { readonly type: "entries"; readonly entries: readonly unknown[] } | { readonly type: "heartbeat" };

function writeSse(res: ServerResponse, event: SseEvent): void {
  res.write(event.type === "heartbeat" ? ": ping\n\n" : `data: ${JSON.stringify(event)}\n\n`);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(json) });
  res.end(json);
}

function statusOf(code: string): number {
  if (code === "invalid_input") return 400;
  if (code === "unknown_ticket") return 404;
  if (code === "unavailable") return 503;
  return 502;
}

function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof OperatorCallError) {
    sendJson(res, statusOf(error.code), { error: error.code, message: error.message });
    return;
  }
  sendJson(res, 500, { error: "internal", message: error instanceof Error ? error.message : "internal error" });
}

function textOf(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

function limitOf(raw: string | null, max: number): number | undefined {
  if (raw === null) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= max ? value : undefined;
}

function conversationOf(raw: string | null): ConversationRef | undefined {
  if (raw === null || raw.length === 0 || raw.length > ID_MAX) return undefined;
  return raw === "main" ? "main" : { ticketId: raw };
}

// `{ value: undefined }`: absent, changes nothing. `{ value: null }`: clears it. `"invalid"`: malformed, so the
// route can 400 before a call ever carries a bad shape.
type FieldResult<T> = { readonly value: T | null | undefined } | "invalid";

function agentModelOf(record: Record<string, unknown>): FieldResult<{ provider: string; model: string }> {
  if (!("model" in record) || record.model === undefined) return { value: undefined };
  if (record.model === null) return { value: null };
  if (typeof record.model !== "object" || Array.isArray(record.model)) return "invalid";
  const raw = record.model as Record<string, unknown>;
  const provider = textOf(raw.provider, ID_MAX);
  const model = textOf(raw.model, ID_MAX);
  return provider === undefined || model === undefined ? "invalid" : { value: { provider, model } };
}

function agentLevelOf(record: Record<string, unknown>): FieldResult<string> {
  if (!("thinkingLevel" in record) || record.thinkingLevel === undefined) return { value: undefined };
  if (record.thinkingLevel === null) return { value: null };
  const level = textOf(record.thinkingLevel, 20);
  return level === undefined ? "invalid" : { value: level };
}

// A local request must name the loopback authority it was sent to. A page on another domain that resolves to
// 127.0.0.1 (DNS rebinding) is same-origin to the browser, but its Host is still that domain.
function loopbackHost(req: IncomingMessage, port: number): boolean {
  const host = req.headers.host;
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function originOk(req: IncomingMessage, port: number, remote: boolean, authority: TailnetAuthority | undefined): boolean {
  const origin = req.headers.origin;
  if (remote) return authority !== undefined && origin === `https://${authority.dns}:${authority.port}`;
  return typeof origin === "string" && (origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`);
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(raw.length === 0 ? {} : JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

// An allow-list, never a path join of whatever was asked for: the page is these files and nothing else.
const STATIC_FILES: Readonly<Record<string, string>> = {
  "index.html": "text/html; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "markdown.js": "text/javascript; charset=utf-8",
  "model.js": "text/javascript; charset=utf-8",
  "tools.js": "text/javascript; charset=utf-8",
  "transcript.js": "text/javascript; charset=utf-8",
};

function staticName(pathname: string): string | undefined {
  if (pathname === "/" || pathname === "/index.html") return "index.html";
  const name = pathname.slice(1);
  return Object.hasOwn(STATIC_FILES, name) ? name : undefined;
}

async function serveStatic(res: ServerResponse, name: string): Promise<void> {
  try {
    const body = await readFile(join(STATIC_DIR, name));
    res.writeHead(200, { "content-type": STATIC_FILES[name] ?? "application/octet-stream", "content-length": body.length });
    res.end(body);
  } catch {
    sendJson(res, 404, { error: "not_found", message: `no static file ${name}` });
  }
}

export async function startConsoleServer(options: ConsoleServerOptions): Promise<ConsoleServer> {
  const hub = new Hub(options.socketPath);
  const log = options.log ?? ((): void => undefined);
  const identity = options.identity ?? FALLBACK_IDENTITY;

  const portOf = (): number => (server.address() as AddressInfo).port;
  let authority: TailnetAuthority | undefined;
  let tailnetStatus: TailnetStatus = { state: "off" };

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL, remote: boolean): Promise<void> {
    const path = url.pathname;
    const method = req.method ?? "GET";

    if (method === "GET" && path === "/api/access") {
      sendJson(res, 200, { ...tailnetStatus, identity });
      return;
    }
    if (method === "GET" && path === "/api/tickets") {
      const status = url.searchParams.get("status");
      const cursor = url.searchParams.get("cursor") ?? undefined;
      const limit = limitOf(url.searchParams.get("limit"), TICKETS_LIMIT_MAX);
      sendJson(res, 200, await hub.call("tickets", "list", { ...(status ? { status } : {}), ...(cursor ? { cursor } : {}), ...(limit === undefined ? {} : { limit }) }));
      return;
    }
    const ticketMatch = /^\/api\/tickets\/([^/]+)$/.exec(path);
    if (method === "GET" && ticketMatch) {
      sendJson(res, 200, await hub.call("tickets", "get", { ticketId: ticketMatch[1] }));
      return;
    }
    if (method === "GET" && path === "/api/health") {
      sendJson(res, 200, await hub.call("health", "read", {}));
      return;
    }
    if (method === "GET" && path === "/api/history") {
      const conversation = conversationOf(url.searchParams.get("conversation"));
      if (conversation === undefined) return void sendJson(res, 400, { error: "invalid_input", message: "conversation must be main or a Ticket id" });
      const before = url.searchParams.get("before") ?? undefined;
      const limit = limitOf(url.searchParams.get("limit"), HISTORY_LIMIT_MAX);
      sendJson(res, 200, await hub.call("chat", "history", { conversation, ...(before ? { before } : {}), ...(limit === undefined ? {} : { limit }) }));
      return;
    }
    if (method === "GET" && path === "/api/follow") {
      const conversation = conversationOf(url.searchParams.get("conversation"));
      if (conversation === undefined) return void sendJson(res, 400, { error: "invalid_input", message: "conversation must be main or a Ticket id" });
      const after = url.searchParams.get("after") ?? undefined;
      let leave: (() => void) | undefined;
      try {
        leave = await hub.join(conversation, after, { onEntries: (entries) => writeSse(res, { type: "entries", entries }), onEnd: () => res.end() });
      } catch (error) {
        sendError(res, error);
        return;
      }
      // Node buffers writeHead until the first write; a browser's EventSource must see the 200 well before the
      // first heartbeat, so headers are flushed immediately.
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
      res.flushHeaders();
      const heartbeat = setInterval(() => writeSse(res, { type: "heartbeat" }), HEARTBEAT_MS);
      const cleanup = (): void => {
        clearInterval(heartbeat);
        leave?.();
      };
      req.on("close", cleanup);
      return;
    }
    if (method === "GET" && path === "/api/agents") {
      const conversation = conversationOf(url.searchParams.get("conversation"));
      if (conversation === undefined) return void sendJson(res, 400, { error: "invalid_input", message: "conversation must be main or a Ticket id" });
      const [settings, catalogue] = await Promise.all([
        hub.call<AgentSettingsResult>("agent", "settings", { conversation }),
        hub.call<AgentCatalogueResult>("agent", "catalogue", {}),
      ]);
      sendJson(res, 200, { settings, catalogue });
      return;
    }
    if (method === "POST" && path === "/api/agent") {
      if (!originOk(req, portOf(), remote, authority)) return void sendJson(res, 403, { error: "forbidden", message: "bad or missing Origin" });
      let body: unknown;
      try {
        body = await readJsonBody(req, AGENT_BODY_MAX);
      } catch {
        return void sendJson(res, 400, { error: "invalid_input", message: "invalid JSON body" });
      }
      const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      const conversation = typeof record.conversation === "string" ? conversationOf(record.conversation) : undefined;
      const model = agentModelOf(record);
      const level = agentLevelOf(record);
      if (conversation === undefined || model === "invalid" || level === "invalid") {
        return void sendJson(res, 400, { error: "invalid_input", message: "conversation is required; model and thinkingLevel must be well-formed" });
      }
      sendJson(
        res,
        200,
        await hub.call<AgentConfigureResult>("agent", "configure", {
          conversation,
          ...(model.value === undefined ? {} : { model: model.value }),
          ...(level.value === undefined ? {} : { thinkingLevel: level.value }),
        }),
      );
      return;
    }
    if (method === "POST" && path === "/api/deliver") {
      if (!originOk(req, portOf(), remote, authority)) return void sendJson(res, 403, { error: "forbidden", message: "bad or missing Origin" });
      let body: unknown;
      try {
        body = await readJsonBody(req, SAY_BODY_MAX);
      } catch {
        return void sendJson(res, 400, { error: "invalid_input", message: "invalid JSON body" });
      }
      const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      const ticketId = textOf(record.ticketId, ID_MAX);
      const text = textOf(record.text, TEXT_MAX);
      const clientMessageId = textOf(record.clientMessageId, ID_MAX);
      if (ticketId === undefined || text === undefined || clientMessageId === undefined) {
        return void sendJson(res, 400, { error: "invalid_input", message: "ticketId, text and clientMessageId are required" });
      }
      sendJson(res, 200, await hub.call<ChatDeliverResult>("chat", "deliver", { ticketId, text, clientMessageId }));
      return;
    }
    if (method === "POST" && path === "/api/say") {
      if (!originOk(req, portOf(), remote, authority)) return void sendJson(res, 403, { error: "forbidden", message: "bad or missing Origin" });
      let body: unknown;
      try {
        body = await readJsonBody(req, SAY_BODY_MAX);
      } catch {
        return void sendJson(res, 400, { error: "invalid_input", message: "invalid JSON body" });
      }
      const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      const text = textOf(record.text, TEXT_MAX);
      const clientMessageId = textOf(record.clientMessageId, ID_MAX);
      const ticketId = typeof record.ticketId === "string" ? textOf(record.ticketId, ID_MAX) : undefined;
      if (text === undefined || clientMessageId === undefined) return void sendJson(res, 400, { error: "invalid_input", message: "text and clientMessageId are required" });
      const sent = ticketId === undefined ? text : `[re: ticket ${ticketId}]\n${text}`;
      sendJson(res, 200, await hub.call<ChatSayResult>("chat", "say", { text: sent, clientMessageId }));
      return;
    }
    sendJson(res, 404, { error: "not_found", message: "no such route" });
  }

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        const remote = proxied(req.headers);
        if (remote ? !admitRemote(req.headers, authority).admitted : !loopbackHost(req, portOf())) return void sendJson(res, 403, { error: "forbidden", message: "not a loopback or admitted tailnet request" });
        const file = req.method === "GET" ? staticName(url.pathname) : undefined;
        if (file !== undefined) return void (await serveStatic(res, file));
        if (!url.pathname.startsWith("/api/")) return void sendJson(res, 404, { error: "not_found", message: "no such route" });
        await handleApi(req, res, url, remote);
      } catch (error) {
        sendError(res, error);
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? DEFAULT_CONSOLE_PORT, "127.0.0.1", resolve);
  });
  const port = portOf();
  log(`pivot console: http://127.0.0.1:${port}/`);

  const tailnet = await startTailnet({ enabled: options.tailscale ?? false, allow: options.allow, localPort: port, log });
  authority = tailnet.authority;
  tailnetStatus = tailnet.status;
  if (tailnet.status.state === "ready") log(`pivot console: ${tailnet.status.url}/ (tailnet)`);

  return {
    port,
    // A follow is a live SSE connection: `close` alone would wait forever for a browser to disconnect it.
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }).then(() => tailnet.close()),
  };
}
