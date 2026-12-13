// The overlap swap end to end: the real supervisor, the real public port (proxy.ts) and real forked generations that
// run the real host assembly on one real SQLite file. Nothing here is faked but the models and the change trigger.
//
// What it proves: a swap under load answers every request, the database is held by one generation at a time, a
// generation that cannot prepare never reaches the database and never takes the port, and a SIGKILLed generation
// leaves a held request to be answered by its successor (structure 01, answer 4a).
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createPortProxy, createSupervisor, isChildMessage, type ChildProcess } from "@pivot/host";
import { waitUntil } from "@pivot/extension-api/testing";

const OPTIONS = { timeout: 120_000 };
const CHILD = fileURLToPath(new URL("./child.ts", import.meta.url));

interface Answer {
  readonly status: number;
  readonly stall: string | undefined;
  readonly body: string;
}

// One connection per request, which is what a client that is not holding a pooled socket does. A keep-alive socket
// already pinned to the departing generation is the one case a byte proxy cannot save: the generation closes it when
// it drains, and a client that writes into that closing socket sees the ordinary keep-alive race and retries. What
// this test measures is the proxy's own promise: a connection it accepts during a swap is answered, never refused.
function get(port: number, path: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}` }, setHost: false, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, stall: res.headers["x-pivot-stall"] as string | undefined, body: text }));
    });
    req.on("error", reject);
    req.end();
  });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
// What supervisor-cli.ts passes as `delay`: a grace period that is still pending when the work is done must not
// hold the process open.
const unrefSleep = (ms: number): Promise<void> => new Promise((resolve) => void setTimeout(resolve, ms).unref());

// A swap forks generations, so it gets more than the default wait.
const until = (what: string, check: () => boolean | Promise<boolean>): Promise<void> => waitUntil(check, what, { ms: 60_000, pollMs: 25 });

// One generation per fork, with the IPC the supervisor speaks.
function world(dir: string, publicPort: number) {
  const names: string[] = [];
  const lines: string[] = [];
  let failNext = false;
  const spawn = ({ cause }: { cause: string }): ChildProcess => {
    const name = `generation ${names.length + 1}`;
    names.push(name);
    const args = ["--dir", dir, "--name", name, ...(cause === "swap" ? ["--standby"] : []), ...(failNext ? ["--fail-prepare"] : [])];
    failNext = false;
    const child = fork(CHILD, args, { stdio: ["ignore", "inherit", "inherit", "ipc"], env: { ...process.env, PIVOT_PUBLIC_PORT: String(publicPort) } });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    return {
      send: (message) => void (child.connected && child.send(message)),
      kill: (signal) => void (child.exitCode === null && child.signalCode === null && child.kill(signal)),
      exited,
      onMessage: (listener) => void child.on("message", (message: unknown) => isChildMessage(message) && listener(message)),
    };
  };
  return { names, lines, spawn, failOnce: () => void (failNext = true) };
}

// Who held the database, in order: "open <name>" when a generation opened it, "close <name>" when it let go.
const databaseLog = (dir: string): string[] => {
  try {
    return readFileSync(join(dir, "database.log"), "utf8").trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

function assertOneHolderAtATime(log: readonly string[]): void {
  let held: string | undefined;
  for (const line of log) {
    const [event, ...rest] = line.split(" ");
    const name = rest.join(" ");
    if (event === "open") {
      assert.equal(held, undefined, `${name} opened the database while ${held} still held it`);
      held = name;
    } else {
      assert.equal(held, name, `${name} closed a database it did not hold`);
      held = undefined;
    }
  }
}

test("a swap under load answers every request, hands the database over once, and survives a generation that cannot prepare", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-swap-"));
  const proxy = await createPortProxy({ port: 0, log: () => undefined, logError: () => undefined });
  const w = world(dir, proxy.port);
  const supervisor = createSupervisor({
    proxy,
    spawn: w.spawn,
    gate: async () => ({ ok: true, output: "" }),
    paused: () => false,
    delay: unrefSleep,
    log: (line) => void w.lines.push(line),
    logError: (line) => void w.lines.push(`ERR ${line}`),
  });

  try {
    supervisor.start();
    await until("the first generation to open", async () => (await get(proxy.port, "/api/health")).status === 200);

    // Under load: a client keeps asking while the checkout change swaps the process underneath it.
    let asking = true;
    const answers: Answer[] = [];
    const load = (async () => {
      while (asking) {
        answers.push(await get(proxy.port, "/api/health"));
        await sleep(5);
      }
    })();

    supervisor.changed("packages/core/src/runtime.ts");
    await supervisor.idle();
    await until("the next generation to serve", () => databaseLog(dir).length >= 3);
    asking = false;
    await load;

    assert.ok(answers.length > 5, `the load ran (${answers.length} requests)`);
    for (const answer of answers) assert.equal(answer.status, 200, `a request was dropped during the swap: ${answer.stall ?? answer.body}`);
    assert.deepEqual(w.names.length, 2, "one swap, one new generation");
    assertOneHolderAtATime(databaseLog(dir));
    assert.deepEqual(databaseLog(dir), ["open generation 1", "close generation 1", "open generation 2"]);

    // A generation that fails to compose or bind: the old one must keep serving and the port must not move.
    w.failOnce();
    supervisor.changed("packages/core/src/runtime.ts");
    await supervisor.idle();
    assert.equal(w.names.length, 3, "a third generation was started and failed to prepare");
    assert.deepEqual(databaseLog(dir), ["open generation 1", "close generation 1", "open generation 2"], "the database never changed hands");
    const served = await get(proxy.port, "/api/health");
    assert.equal(served.status, 200, "the generation that was already serving still serves");
    assert.ok(
      w.lines.some((line) => line.includes("never prepared") && line.includes("keeps serving")),
      "the supervisor said why the change was not applied",
    );
  } finally {
    await supervisor.stop();
    await proxy.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a SIGKILLed generation leaves a held request for its successor to answer", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-kill-"));
  const proxy = await createPortProxy({ port: 0, log: () => undefined, logError: () => undefined });
  const w = world(dir, proxy.port);
  const supervisor = createSupervisor({
    proxy,
    spawn: w.spawn,
    gate: async () => ({ ok: true, output: "" }),
    paused: () => false,
    delay: unrefSleep,
    log: (line) => void w.lines.push(line),
    logError: (line) => void w.lines.push(`ERR ${line}`),
  });

  try {
    supervisor.start();
    await until("the first generation to open", async () => (await get(proxy.port, "/api/health")).status === 200);

    supervisor.signal("SIGKILL");
    await until("the supervisor to notice the kill", () => w.lines.some((line) => line.includes("restarting in")));

    // The request a person makes while nothing is live. It is held, not refused, and the next generation answers it.
    const held = get(proxy.port, "/api/health");
    const answer = await held;
    assert.equal(answer.status, 200, `the held request was not answered: ${answer.stall ?? answer.body}`);
    assert.equal(w.names.length, 2, "the kill cost exactly one restart");
    // A killed generation records no close: its process is gone, and the file handle with it. That is why the
    // successor may open the database although nothing ever released it.
    assert.deepEqual(databaseLog(dir), ["open generation 1", "open generation 2"]);
  } finally {
    await supervisor.stop();
    await proxy.close();
    await rm(dir, { recursive: true, force: true });
  }
});
