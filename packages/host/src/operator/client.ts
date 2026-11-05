import { connect, type Socket } from "node:net";
import { encodeFrame, FrameDecoder } from "./frames.ts";
import { OPERATOR_PROTOCOL_VERSION, type OperatorErrorBody, type ServerMessage } from "./protocol.ts";

export class OperatorCallError extends Error {
  readonly code: string;
  constructor(body: { readonly code: string; readonly message: string }) {
    super(body.message);
    this.name = "OperatorCallError";
    this.code = body.code;
  }
}

export interface OperatorSubscription {
  readonly id: string;
  // Asks the server to end it; resolves with the `end` the server sent.
  cancel(): Promise<string | undefined>;
  // Settles with the end's reason when the server ends the subscription or the connection drops.
  readonly ended: Promise<string | undefined>;
}

export interface OperatorClient {
  readonly serverId: string;
  readonly services: readonly string[];
  call<T = unknown>(service: string, member: string, args?: unknown): Promise<T>;
  subscribe(service: string, member: string, args: unknown, onUpdate: (update: unknown) => void): Promise<OperatorSubscription>;
  close(): Promise<void>;
  readonly closed: Promise<void>;
}

interface Pending {
  readonly resolve: (message: Extract<ServerMessage, { type: "response" }>) => void;
  readonly reject: (error: Error) => void;
}

interface Watching {
  readonly onUpdate: (update: unknown) => void;
  readonly end: (reason: string | undefined) => void;
}

// A minimal client of the operator protocol: the handshake, calls, and subscriptions.
export async function connectOperator(socketPath: string): Promise<OperatorClient> {
  const socket: Socket = connect(socketPath);
  const decoder = new FrameDecoder();
  const pending = new Map<string, Pending>();
  const watching = new Map<string, Watching>();
  let hello: ((message: ServerMessage) => void) | undefined;
  let next = 0;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const dropped = (): void => {
    for (const waiting of pending.values()) waiting.reject(new Error("the operator connection closed"));
    pending.clear();
    for (const sub of [...watching.values()]) sub.end(undefined);
    watching.clear();
    resolveClosed();
  };
  socket.on("close", dropped);
  socket.on("error", () => undefined);
  socket.on("data", (chunk) => {
    for (const frame of decoder.push(chunk)) {
      const message = JSON.parse(frame.toString("utf8")) as ServerMessage;
      if (hello !== undefined) {
        const answer = hello;
        hello = undefined;
        answer(message);
      } else if (message.type === "response") {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        waiting?.resolve(message);
      } else if (message.type === "update") {
        watching.get(message.id)?.onUpdate(message.update);
      } else if (message.type === "end") {
        const sub = watching.get(message.id);
        watching.delete(message.id);
        sub?.end(message.reason);
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const greeting = await new Promise<ServerMessage>((resolve) => {
    hello = resolve;
    socket.write(encodeFrame({ type: "hello", version: OPERATOR_PROTOCOL_VERSION }));
  });
  if (greeting.type !== "hello") {
    socket.destroy();
    throw new OperatorCallError(greeting.type === "hello_error" || greeting.type === "error" ? greeting : { code: "bad_frame", message: "no hello answer" });
  }

  const request = (service: string, member: string, args: unknown): { readonly id: string; readonly answer: Promise<Extract<ServerMessage, { type: "response" }>> } => {
    const id = `c${++next}`;
    const answer = new Promise<Extract<ServerMessage, { type: "response" }>>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.write(encodeFrame({ type: "request", id, call: { service, member, args } }));
    });
    return { id, answer };
  };
  const resultOf = (response: Extract<ServerMessage, { type: "response" }>): unknown => {
    if (!response.ok) throw new OperatorCallError(response.error as OperatorErrorBody);
    return response.result;
  };

  return {
    serverId: greeting.serverId,
    services: greeting.services,
    closed,
    async call<T>(service: string, member: string, args?: unknown): Promise<T> {
      return resultOf(await request(service, member, args).answer) as T;
    },
    async subscribe(service, member, args, onUpdate) {
      const { id, answer } = request(service, member, args);
      let end!: (reason: string | undefined) => void;
      const ended = new Promise<string | undefined>((resolve) => {
        end = resolve;
      });
      watching.set(id, { onUpdate, end });
      try {
        resultOf(await answer);
      } catch (error) {
        watching.delete(id);
        throw error;
      }
      return {
        id,
        ended,
        cancel() {
          if (watching.has(id)) socket.write(encodeFrame({ type: "cancel", id }));
          return ended;
        },
      };
    },
    async close() {
      socket.end();
      await closed;
    },
  };
}
