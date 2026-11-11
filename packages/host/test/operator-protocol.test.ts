import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { connectOperator } from "../src/operator/client.ts";
import { encodeFrame, FrameDecoder, FrameTooLargeError } from "../src/operator/frames.ts";
import { OPERATOR_MAX_FRAME_BYTES } from "../src/operator/protocol.ts";
import { startOperatorServer, type OperatorServer } from "../src/operator/server.ts";
import type { Member, Sink } from "../src/operator/services.ts";
import { deferred, withTimeout } from "./kit.ts";

// These frames carry fixture services, so the registry those services would read is empty and never asked.
const noModels = (): ReturnType<typeof createModels> => createModels();

const OPTIONS = { timeout: 30_000 };

function inTempDir<T>(body: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-op-"));
  return body(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function fixture() {
  const sinks: Sink[] = [];
  const stops = { count: 0, waits: [] as ReturnType<typeof deferred<void>>[] };
  const services = new Map<string, Member>([
    ["echo.say", { kind: "call", run: async (args) => args }],
    ["echo.fail", { kind: "call", run: async () => Promise.reject(new Error("secret detail /private/path")) }],
    ["echo.slow", { kind: "call", run: () => new Promise<never>(() => undefined) }],
    [
      "ticks.follow",
      {
        kind: "subscribe",
        open: async () => {
          const stopped = deferred();
          stops.waits.push(stopped);
          return {
            start: (sink) => void sinks.push(sink),
            stop: async () => {
              stops.count += 1;
              stopped.resolve();
            },
          };
        },
      },
    ],
  ]);
  return { services, sinks, stops };
}

async function serve(dir: string, options: { readonly helloTimeoutMs?: number; readonly maxFrameBytes?: number } = {}) {
  const parts = fixture();
  const server = await startOperatorServer({ socketPath: join(dir, "operator.sock"), core: () => undefined, models: noModels, instance: "test", services: parts.services, ...options });
  return { ...parts, server };
}

interface Raw {
  readonly socket: Socket;
  readonly closed: Promise<void>;
  send(message: unknown): void;
  next(): Promise<Record<string, unknown>>;
}

async function raw(path: string): Promise<Raw> {
  const socket = connect(path);
  const decoder = new FrameDecoder(2 * OPERATOR_MAX_FRAME_BYTES);
  const queue: Record<string, unknown>[] = [];
  const waiting: ((message: Record<string, unknown>) => void)[] = [];
  const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
  socket.on("error", () => undefined);
  socket.on("data", (chunk) => {
    for (const frame of decoder.push(chunk)) {
      const message = JSON.parse(frame.toString("utf8")) as Record<string, unknown>;
      const waiter = waiting.shift();
      if (waiter) waiter(message);
      else queue.push(message);
    }
  });
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  return {
    socket,
    closed,
    send: (message) => void socket.write(encodeFrame(message, 2 * OPERATOR_MAX_FRAME_BYTES)),
    next: () => {
      const ready = queue.shift();
      return ready ? Promise.resolve(ready) : withTimeout(new Promise<Record<string, unknown>>((resolve) => waiting.push(resolve)), "a server message");
    },
  };
}

const HELLO = { type: "hello", version: 1 };

test("frames: empty, exactly the maximum, over the maximum, split across chunks, many in one chunk", () => {
  const decoder = new FrameDecoder(16);
  assert.deepEqual(decoder.push(Buffer.from([0, 0, 0, 0])).map((frame) => frame.length), [0], "an empty frame is a frame");

  const exact = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.alloc(16, 0x61)]);
  assert.equal(new FrameDecoder(16).push(exact)[0]?.length, 16, "exactly the maximum is accepted");
  assert.throws(() => new FrameDecoder(16).push(Buffer.from([0, 0, 0, 17])), FrameTooLargeError, "over the maximum fails on the header alone");
  assert.throws(() => encodeFrame({ pad: "x".repeat(32) }, 16), FrameTooLargeError);

  const frame = encodeFrame({ a: 1 });
  const split = new FrameDecoder();
  const seen: Buffer[] = [];
  for (const byte of frame) seen.push(...split.push(Buffer.from([byte])));
  assert.equal(seen.length, 1, "bytes one at a time still make one frame");
  assert.deepEqual(JSON.parse(seen[0]!.toString("utf8")), { a: 1 });

  const many = new FrameDecoder().push(Buffer.concat([encodeFrame({ n: 1 }), encodeFrame({ n: 2 }), encodeFrame({ n: 3 }), encodeFrame({ n: 4 }).subarray(0, 5)]));
  assert.deepEqual(many.map((part) => (JSON.parse(part.toString("utf8")) as { n: number }).n), [1, 2, 3], "several frames in one chunk, and the cut one waits");
});

test("handshake: a good hello is answered with the server id and the services", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server } = await serve(dir);
    const client = await connectOperator(server.socketPath);
    assert.ok(client.serverId.length > 0);
    assert.ok(client.services.includes("echo.say"));
    assert.deepEqual(await client.call("echo", "say", { a: 1 }), { a: 1 });
    await client.close();
    await server.close();
  });
});

test("handshake: a wrong version is refused and the connection closes", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server } = await serve(dir);
    const client = await raw(server.socketPath);
    client.send({ type: "hello", version: 99 });
    const answer = await client.next();
    assert.equal(answer.type, "hello_error");
    assert.equal(answer.code, "unsupported_version");
    assert.deepEqual(answer.supported, [1]);
    await withTimeout(client.closed, "the connection to close");
    await server.close();
  });
});

test("handshake: a client that sends no hello is dropped after the time limit", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server } = await serve(dir, { helloTimeoutMs: 30 });
    const client = await raw(server.socketPath);
    const answer = await client.next();
    assert.deepEqual([answer.type, answer.code], ["error", "hello_timeout"]);
    await withTimeout(client.closed, "the connection to close");
    await server.close();
  });
});

test("handshake: anything before hello is refused and closes the connection", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server } = await serve(dir);
    const early = await raw(server.socketPath);
    early.send({ type: "request", id: "1", call: { service: "echo", member: "say" } });
    assert.equal((await early.next()).code, "hello_required");
    await withTimeout(early.closed, "the connection to close");

    const empty = await raw(server.socketPath);
    empty.socket.write(Buffer.from([0, 0, 0, 0]));
    assert.equal((await empty.next()).code, "bad_frame");
    await withTimeout(empty.closed, "the connection to close");
    await server.close();
  });
});

test("a frame over the maximum closes the connection with frame_too_large, one of exactly the maximum is served", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server } = await serve(dir);
    const over = await raw(server.socketPath);
    const header = Buffer.alloc(4);
    header.writeUInt32BE(OPERATOR_MAX_FRAME_BYTES + 1, 0);
    over.socket.write(header);
    assert.equal((await over.next()).code, "frame_too_large");
    await withTimeout(over.closed, "the connection to close");

    const exact = await raw(server.socketPath);
    const base = JSON.stringify({ ...HELLO, pad: "" }).length;
    const payload = Buffer.from(JSON.stringify({ ...HELLO, pad: "p".repeat(OPERATOR_MAX_FRAME_BYTES - base) }), "utf8");
    assert.equal(payload.length, OPERATOR_MAX_FRAME_BYTES);
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(payload.length, 0);
    exact.socket.write(Buffer.concat([prefix, payload]));
    assert.equal((await exact.next()).type, "hello");
    exact.socket.destroy();
    await server.close();
  });
});

test("frames split across writes and many in one write are served in order", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server } = await serve(dir);
    const client = await raw(server.socketPath);
    const frame = encodeFrame(HELLO);
    client.socket.write(frame.subarray(0, 3));
    client.socket.write(frame.subarray(3, 6));
    client.socket.write(frame.subarray(6));
    assert.equal((await client.next()).type, "hello");

    const call = (id: string) => encodeFrame({ type: "request", id, call: { service: "echo", member: "say", args: { id } } });
    client.socket.write(Buffer.concat([call("a"), call("b"), call("c")]));
    const ids = [(await client.next()).id, (await client.next()).id, (await client.next()).id];
    assert.deepEqual([...ids].sort(), ["a", "b", "c"]);
    client.socket.destroy();
    await server.close();
  });
});

test("errors: an unknown service or member, a duplicate id and a failing call", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server } = await serve(dir);
    const client = await raw(server.socketPath);
    client.send(HELLO);
    await client.next();
    const ask = async (id: string, service: string, member: string): Promise<Record<string, unknown>> => {
      client.send({ type: "request", id, call: { service, member } });
      return client.next();
    };
    const unknownService = await ask("1", "nope", "say");
    assert.deepEqual([unknownService.ok, (unknownService.error as { code: string }).code], [false, "unknown_service"]);
    assert.equal(((await ask("2", "echo", "nope")).error as { code: string }).code, "unknown_member");

    const failed = (await ask("3", "echo", "fail")).error as { code: string; message: string };
    assert.deepEqual(failed, { code: "internal", message: "internal error" }, "no detail of the failure leaves the server");

    client.send({ type: "request", id: "4", call: { service: "echo", member: "slow" } });
    client.send({ type: "request", id: "4", call: { service: "echo", member: "say" } });
    assert.equal(((await client.next()).error as { code: string }).code, "duplicate_id");

    client.send({ type: "cancel", id: "4" });
    const cancelled = await client.next();
    assert.deepEqual([cancelled.id, (cancelled.error as { code: string }).code], ["4", "cancelled"]);
    client.socket.destroy();
    await server.close();
  });
});

test("a cancel ends a subscription, and the source is stopped", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server, sinks, stops } = await serve(dir);
    const client = await connectOperator(server.socketPath);
    const updates: unknown[] = [];
    const first = deferred();
    const subscription = await client.subscribe("ticks", "follow", {}, (update) => {
      updates.push(update);
      first.resolve();
    });
    sinks[0]!.update({ n: 1 });
    await withTimeout(first.promise, "the first update");
    assert.deepEqual(updates, [{ n: 1 }]);
    assert.equal(await subscription.cancel(), "cancelled");
    await withTimeout(stops.waits[0]!.promise, "the subscription's source to stop");
    assert.equal(stops.count, 1);
    sinks[0]!.update({ n: 2 });
    await client.call("echo", "say", {});
    assert.deepEqual(updates, [{ n: 1 }], "nothing arrives after the cancel");
    await client.close();
    await server.close();
  });
});

test("a subscription the source ends gets an end with its reason, and a disconnect stops the subscriptions", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const { server, sinks, stops } = await serve(dir);
    const first = await connectOperator(server.socketPath);
    const ended = await first.subscribe("ticks", "follow", {}, () => undefined);
    sinks[0]!.end("done");
    assert.equal(await withTimeout(ended.ended, "the end"), "done");
    await withTimeout(stops.waits[0]!.promise, "the source to stop");
    assert.equal(stops.count, 1);

    const second = await connectOperator(server.socketPath);
    await second.subscribe("ticks", "follow", {}, () => undefined);
    await second.close();
    await withTimeout(stops.waits[1]!.promise, "the disconnected client's subscription to stop");
    assert.equal(stops.count, 2);
    await first.close();
    await server.close();
  });
});

test("the socket is owner-only, a stale socket file from a killed process is replaced, and close removes it", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const path = join(dir, "operator.sock");
    const child = spawn(
      process.execPath,
      ["-e", `require("node:net").createServer().listen(${JSON.stringify(path)}, () => console.log("listening"))`],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const listening = new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    await withTimeout(listening, "the child to listen");
    child.kill("SIGKILL");
    await withTimeout(exited, "the child to die");
    assert.ok(lstatSync(path).isSocket(), "the killed process left its socket file");

    const server: OperatorServer = await startOperatorServer({ socketPath: path, core: () => undefined, models: noModels, instance: "test", services: fixture().services });
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const client = await connectOperator(path);
    assert.deepEqual(await client.call("echo", "say", 1), 1, "the new server answers on the replaced path");

    const closed = client.closed;
    await server.close();
    await withTimeout(closed, "the server to drop its client");
    assert.equal(existsSync(path), false, "close removed the socket");
  });
});

test("a file that is not a socket at the path is left alone and the start fails", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const path = join(dir, "operator.sock");
    writeFileSync(path, "precious");
    await assert.rejects(startOperatorServer({ socketPath: path, core: () => undefined, models: noModels, instance: "test", services: fixture().services }), /not a socket/);
    assert.equal(lstatSync(path).isFile(), true);
  });
});
