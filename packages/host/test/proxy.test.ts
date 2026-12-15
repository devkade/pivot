// The public port on its own: a real TCP client, a real upstream server, and the supervisor's four verbs. Nothing
// here opens a database or forks a process; the supervisor's own tests drive the sequence (supervisor.test.ts).
import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { after, test } from "node:test";
import { createPortProxy, type PortProxy } from "../src/proxy.ts";

const log = (): void => undefined;
const closers: (() => Promise<void>)[] = [];
after(async () => {
  for (const close of closers.splice(0)) await close();
});

async function proxyOn(maxPending?: number): Promise<PortProxy> {
  const proxy = await createPortProxy({ port: 0, ...(maxPending === undefined ? {} : { maxPending }), log, logError: log });
  closers.push(() => proxy.close());
  return proxy;
}

// An upstream that names itself in every answer, so a test can see which generation served a request.
async function generation(name: string): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("data", () => {
      const body = `served by ${name}`;
      socket.end(`HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`);
    });
  });
  const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
  const close = (): Promise<void> => new Promise<void>((resolve) => server.close(() => resolve()));
  closers.push(close);
  return { port, close };
}

interface Answer {
  readonly status: number;
  readonly stall: string | undefined;
  readonly body: string;
}

function get(port: number, path = "/api/health"): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET" }, (res: IncomingMessage) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, stall: res.headers["x-pivot-stall"] as string | undefined, body: text }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("a long hold gives the client a retryable answer", { timeout: 8_000 }, async () => {
  const proxy = await proxyOn();
  const answer = await get(proxy.port);
  assert.equal(answer.status, 503);
  assert.equal(answer.stall, "restarting");
});

test("a connection that arrives while nothing is live is held, then answered by the generation that opens", async () => {
  const proxy = await proxyOn();
  proxy.hold();
  const held = get(proxy.port);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const next = await generation("generation 2");
  proxy.activate(next.port);
  const answer = await held;
  assert.equal(answer.status, 200);
  assert.equal(answer.body, "served by generation 2", "the request waited instead of being refused");
});

test("a swap under load drops no request: every request in flight is answered by one generation or the next", async () => {
  const proxy = await proxyOn();
  const first = await generation("generation 1");
  const second = await generation("generation 2");
  proxy.activate(first.port);
  assert.equal((await get(proxy.port)).body, "served by generation 1");

  const inFlight = Array.from({ length: 20 }, () => get(proxy.port));
  proxy.hold();
  const duringHold = Array.from({ length: 20 }, () => get(proxy.port));
  await new Promise((resolve) => setTimeout(resolve, 20));
  proxy.activate(second.port);
  const answers = await Promise.all([...inFlight, ...duringHold]);
  assert.equal(answers.length, 40);
  for (const answer of answers) {
    assert.equal(answer.status, 200, answer.body);
    assert.ok(answer.body === "served by generation 1" || answer.body === "served by generation 2", answer.body);
  }
  assert.ok(
    answers.some((answer) => answer.body === "served by generation 2"),
    "the held requests landed on the new generation",
  );
});

test("a request the departing generation took and closed unanswered reaches the next generation, not a reset", async () => {
  const proxy = await proxyOn();
  // What a server on its way out does to a connection whose request it has not parsed yet: closes it, writing nothing.
  let took!: (socket: Socket) => void;
  const tookRequest = new Promise<Socket>((resolve) => (took = resolve));
  const departing: Server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", () => took(socket));
  });
  const departingPort = await new Promise<number>((resolve) => departing.listen(0, "127.0.0.1", () => resolve((departing.address() as { port: number }).port)));
  closers.push(() => new Promise<void>((resolve) => departing.close(() => resolve())));
  proxy.activate(departingPort);

  const answer = get(proxy.port);
  const taken = await tookRequest;
  proxy.hold();
  departing.close();
  taken.end();
  const next = await generation("generation 2");
  proxy.activate(next.port);

  const answered = await answer;
  assert.equal(answered.status, 200);
  assert.equal(answered.body, "served by generation 2", "the request was sent again to the generation that holds the port now");
});

test("a write lost after acceptance returns retryable downtime without replaying it", async () => {
  const proxy = await proxyOn();
  const taken = Promise.withResolvers<Socket>();
  const departing = createServer((socket) => socket.once("data", () => taken.resolve(socket)));
  const port = await new Promise<number>((resolve) => departing.listen(0, "127.0.0.1", () => resolve((departing.address() as { port: number }).port)));
  proxy.activate(port);
  const answer = fetch(`http://127.0.0.1:${proxy.port}/api/say`, { method: "POST", body: "one" });
  const socket = await taken.promise;
  proxy.hold();
  departing.close();
  socket.end();
  const next = await generation("generation 2");
  proxy.activate(next.port);
  assert.equal((await answer).status, 503);
});

test("a dead generation's held request is answered rather than dropped", async () => {
  const proxy = await proxyOn();
  const gone = await generation("generation 1");
  proxy.activate(gone.port);
  await gone.close();
  const answer = await get(proxy.port);
  assert.equal(answer.status, 503);
  assert.equal(answer.stall, "restarting");
});

test("each reason why nothing is live has its own constant 503", async () => {
  const proxy = await proxyOn();
  proxy.stall({ kind: "disabled" });
  const disabled = await get(proxy.port);
  assert.equal(disabled.status, 503);
  assert.equal(disabled.stall, "disabled");
  assert.match(disabled.body, /server\.enabled/);

  proxy.stall({ kind: "failed", diagnostics: "3 starts in a row never opened" });
  const failed = await get(proxy.port);
  assert.equal(failed.stall, "failed");
  assert.match(failed.body, /3 starts in a row never opened/);

  proxy.stall({ kind: "handover" });
  const handover = await get(proxy.port);
  assert.equal(handover.stall, "handover", "a handover past its budget is its own retryable answer (#705)");
  assert.match(handover.body, /retry/);

  proxy.stall({ kind: "restarting" });
  assert.equal((await get(proxy.port)).stall, "restarting");
});

test("a held connection waits for the reason, and the stall answers it without a generation", async () => {
  const proxy = await proxyOn();
  proxy.hold();
  const held = get(proxy.port);
  await new Promise((resolve) => setTimeout(resolve, 20));
  proxy.stall({ kind: "failed", diagnostics: "the gate failed" });
  const answer = await held;
  assert.equal(answer.status, 503);
  assert.equal(answer.stall, "failed");
});

test("past maxPending the oldest held connection is answered 503 instead of waiting forever", async () => {
  const proxy = await proxyOn(2);
  proxy.hold();
  const first = get(proxy.port, "/api/health?n=1");
  await new Promise((resolve) => setTimeout(resolve, 20));
  const rest = [get(proxy.port, "/api/health?n=2"), get(proxy.port, "/api/health?n=3")];
  const evicted = await first;
  assert.equal(evicted.status, 503);
  assert.equal(evicted.stall, "restarting");

  const live = await generation("generation 2");
  proxy.activate(live.port);
  for (const answer of await Promise.all(rest)) assert.equal(answer.status, 200);
});

test("the port is bound once and never moves, whatever the generations do", async () => {
  const proxy = await proxyOn();
  const first = await generation("generation 1");
  const second = await generation("generation 2");
  const port = proxy.port;
  proxy.activate(first.port);
  proxy.hold();
  proxy.activate(second.port);
  assert.equal(proxy.port, port);
  assert.equal((await get(proxy.port)).body, "served by generation 2");
});

test("a port already in use names the settings key that chose it", async () => {
  const proxy = await proxyOn();
  await assert.rejects(() => createPortProxy({ port: proxy.port, log, logError: log }), /server\.port/);
});
