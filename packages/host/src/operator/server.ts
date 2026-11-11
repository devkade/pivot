import { randomUUID } from "node:crypto";
import { chmod, lstat, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import type { Models } from "@earendil-works/pi-ai";
import { CoreError, type ConsoleCore } from "@pivot/core";
import { encodeFrame, FrameDecoder, FrameTooLargeError } from "./frames.ts";
import {
  OPERATOR_HELLO_TIMEOUT_MS,
  OPERATOR_MAX_FRAME_BYTES,
  OPERATOR_PROTOCOL_VERSION,
  type OperatorErrorBody,
  type OperatorErrorCode,
  type ServerMessage,
} from "./protocol.ts";
import { createServices, ServiceError, type Opened, type ServiceTable } from "./services.ts";

export interface OperatorServerOptions {
  readonly socketPath: string;
  readonly core: () => ConsoleCore | undefined;
  // Pi's model registry, for the calls that offer or clamp a model choice.
  readonly models: () => Models;
  readonly instance: string;
  readonly serverId?: string;
  readonly helloTimeoutMs?: number;
  readonly maxFrameBytes?: number;
  readonly services?: ServiceTable;
}

export interface OperatorServer {
  readonly socketPath: string;
  close(): Promise<void>;
}

const MAX_CALLS = 64;
const MAX_SUBSCRIPTIONS = 32;
const ID_MAX = 128;
// A client that does not read is cut off rather than buffered without bound.
const MAX_BUFFERED_BYTES = 16 * OPERATOR_MAX_FRAME_BYTES;

type Active = { readonly kind: "call" } | { readonly kind: "subscription"; opened?: Opened };

function errorBody(error: unknown): OperatorErrorBody {
  if (error instanceof ServiceError || error instanceof CoreError) return { code: error.code, message: error.message };
  return { code: "internal", message: "internal error" };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const idOf = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 && value.length <= ID_MAX ? value : undefined);

class Connection {
  readonly #socket: Socket;
  readonly #services: ServiceTable;
  readonly #serviceNames: ReadonlySet<string>;
  readonly #serverId: string;
  readonly #max: number;
  readonly #decoder: FrameDecoder;
  readonly #active = new Map<string, Active>();
  readonly #onClosed: () => void;
  #greeted = false;
  #closed = false;
  #helloTimer: ReturnType<typeof setTimeout>;

  constructor(socket: Socket, services: ServiceTable, serverId: string, max: number, helloTimeoutMs: number, onClosed: () => void) {
    this.#socket = socket;
    this.#services = services;
    this.#serviceNames = new Set([...services.keys()].map((name) => name.split(".")[0]!));
    this.#serverId = serverId;
    this.#max = max;
    this.#decoder = new FrameDecoder(max);
    this.#onClosed = onClosed;
    this.#helloTimer = setTimeout(() => {
      if (!this.#greeted) this.#fatal("hello_timeout", "no hello within the time limit");
    }, helloTimeoutMs);
    socket.on("data", (chunk) => this.#onData(chunk));
    socket.on("close", () => this.shutdown());
    socket.on("error", () => this.shutdown());
  }

  shutdown(): void {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#helloTimer);
    const active = [...this.#active.values()];
    this.#active.clear();
    for (const entry of active) if (entry.kind === "subscription") void entry.opened?.stop().catch(() => undefined);
    this.#socket.destroy();
    this.#onClosed();
  }

  #send(message: ServerMessage): void {
    if (this.#closed) return;
    this.#socket.write(encodeFrame(message, this.#max));
    if (this.#socket.writableLength > MAX_BUFFERED_BYTES) this.shutdown();
  }

  // Sends a response; a result too large for one frame becomes an error the client can act on.
  #respond(id: string, outcome: { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error: OperatorErrorBody }): void {
    try {
      this.#send({ type: "response", id, ...outcome });
    } catch (error) {
      if (!(error instanceof FrameTooLargeError)) throw error;
      this.#send({ type: "response", id, ok: false, error: { code: "response_too_large", message: "the result does not fit one frame; ask for less" } });
    }
  }

  // Tells the client why, then closes once the message is flushed.
  #fatal(code: OperatorErrorCode, message: string): void {
    if (this.#closed) return;
    this.#send({ type: "error", code, message });
    this.#closeAfterFlush();
  }

  #closeAfterFlush(): void {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#helloTimer);
    const active = [...this.#active.values()];
    this.#active.clear();
    for (const entry of active) if (entry.kind === "subscription") void entry.opened?.stop().catch(() => undefined);
    this.#socket.destroySoon();
    this.#onClosed();
  }

  #onData(chunk: Buffer): void {
    if (this.#closed) return;
    let frames: Buffer[];
    try {
      frames = this.#decoder.push(chunk);
    } catch (error) {
      if (error instanceof FrameTooLargeError) return this.#fatal("frame_too_large", error.message);
      throw error;
    }
    for (const frame of frames) {
      if (this.#closed) return;
      this.#onFrame(frame);
    }
  }

  #onFrame(frame: Buffer): void {
    let message: unknown;
    try {
      message = JSON.parse(frame.toString("utf8"));
    } catch {
      return this.#fatal("bad_frame", "the frame is not valid JSON");
    }
    if (!isRecord(message) || typeof message.type !== "string") return this.#fatal("bad_frame", "the frame is not a message");
    if (!this.#greeted) {
      if (message.type !== "hello") return this.#fatal("hello_required", "send hello first");
      if (message.version !== OPERATOR_PROTOCOL_VERSION) {
        this.#send({ type: "hello_error", code: "unsupported_version", message: `protocol version ${String(message.version)} is not supported`, supported: [OPERATOR_PROTOCOL_VERSION] });
        return this.#closeAfterFlush();
      }
      this.#greeted = true;
      clearTimeout(this.#helloTimer);
      return this.#send({ type: "hello", version: OPERATOR_PROTOCOL_VERSION, serverId: this.#serverId, services: [...this.#services.keys()] });
    }
    if (message.type === "request") return this.#onRequest(message);
    if (message.type === "cancel") return this.#onCancel(message);
    this.#fatal("bad_frame", `unexpected message type ${message.type}`);
  }

  #onCancel(message: Record<string, unknown>): void {
    const id = idOf(message.id);
    const entry = id === undefined ? undefined : this.#active.get(id);
    if (id === undefined || entry === undefined) return;
    this.#active.delete(id);
    if (entry.kind === "call") return this.#respond(id, { ok: false, error: { code: "cancelled", message: "the call was cancelled" } });
    this.#send({ type: "end", id, reason: "cancelled" });
    void entry.opened?.stop().catch(() => undefined);
  }

  #onRequest(message: Record<string, unknown>): void {
    const id = idOf(message.id);
    if (id === undefined) return this.#fatal("bad_frame", "a request needs an id of 1 to 128 characters");
    const call = message.call;
    if (!isRecord(call) || typeof call.service !== "string" || typeof call.member !== "string") {
      return this.#respond(id, { ok: false, error: { code: "invalid_input", message: "call must be {service, member, args?}" } });
    }
    if (this.#active.has(id)) return this.#respond(id, { ok: false, error: { code: "duplicate_id", message: "the id is in use" } });
    if (!this.#serviceNames.has(call.service)) return this.#respond(id, { ok: false, error: { code: "unknown_service", message: `unknown service ${call.service}` } });
    const member = this.#services.get(`${call.service}.${call.member}`);
    if (member === undefined) return this.#respond(id, { ok: false, error: { code: "unknown_member", message: `unknown member ${call.service}.${call.member}` } });
    const subscriptions = [...this.#active.values()].filter((entry) => entry.kind === "subscription").length;
    if (this.#active.size - subscriptions >= MAX_CALLS || subscriptions >= MAX_SUBSCRIPTIONS) {
      return this.#respond(id, { ok: false, error: { code: "too_many", message: "too many requests in flight" } });
    }

    if (member.kind === "call") {
      const entry: Active = { kind: "call" };
      this.#active.set(id, entry);
      member.run(call.args).then(
        (result) => this.#finishCall(id, entry, { ok: true, result: result ?? null }),
        (error: unknown) => this.#finishCall(id, entry, { ok: false, error: errorBody(error) }),
      );
      return;
    }
    const entry: Active = { kind: "subscription" };
    this.#active.set(id, entry);
    member.open(call.args).then(
      (opened) => {
        if (this.#active.get(id) !== entry) return void opened.stop().catch(() => undefined);
        entry.opened = opened;
        this.#respond(id, { ok: true, result: { subscribed: true } });
        opened.start({
          update: (update) => this.#update(id, entry, update),
          end: (reason) => this.#end(id, entry, reason),
        });
      },
      (error: unknown) => {
        if (this.#active.get(id) !== entry) return;
        this.#active.delete(id);
        this.#respond(id, { ok: false, error: errorBody(error) });
      },
    );
  }

  #finishCall(id: string, entry: Active, outcome: { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error: OperatorErrorBody }): void {
    if (this.#active.get(id) !== entry) return;
    this.#active.delete(id);
    this.#respond(id, outcome);
  }

  #update(id: string, entry: Active, update: unknown): void {
    if (this.#active.get(id) !== entry) return;
    try {
      this.#send({ type: "update", id, update });
    } catch (error) {
      if (!(error instanceof FrameTooLargeError)) throw error;
      this.#end(id, entry, "update_too_large");
    }
  }

  #end(id: string, entry: Active, reason?: string): void {
    if (this.#active.get(id) !== entry) return;
    this.#active.delete(id);
    this.#send({ type: "end", id, ...(reason === undefined ? {} : { reason }) });
    if (entry.kind === "subscription") void entry.opened?.stop().catch(() => undefined);
  }
}

// A leftover socket file (the process was killed) is removed; any other file at the path is left alone and fails the start.
async function removeStale(path: string): Promise<void> {
  let stat;
  try {
    stat = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!stat.isSocket()) throw new Error(`operator: ${path} exists and is not a socket`);
  await rm(path, { force: true });
}

export async function startOperatorServer(options: OperatorServerOptions): Promise<OperatorServer> {
  const services = options.services ?? createServices({ core: options.core, instance: options.instance, models: options.models });
  const serverId = options.serverId ?? randomUUID();
  const max = options.maxFrameBytes ?? OPERATOR_MAX_FRAME_BYTES;
  const helloTimeoutMs = options.helloTimeoutMs ?? OPERATOR_HELLO_TIMEOUT_MS;
  const connections = new Set<Connection>();
  await removeStale(options.socketPath);

  const server: Server = createServer((socket) => {
    const connection: Connection = new Connection(socket, services, serverId, max, helloTimeoutMs, () => connections.delete(connection));
    connections.add(connection);
  });
  // The socket is created owner-only: the mask is in force while it is bound, and chmod makes the mode sure.
  const mask = process.umask(0o177);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } finally {
    process.umask(mask);
  }
  await chmod(options.socketPath, 0o600);

  let closed: Promise<void> | undefined;
  return {
    socketPath: options.socketPath,
    close() {
      closed ??= (async () => {
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
        for (const connection of [...connections]) connection.shutdown();
        await stopped;
        await rm(options.socketPath, { force: true });
      })();
      return closed;
    },
  };
}
