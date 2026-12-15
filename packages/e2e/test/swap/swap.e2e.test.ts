// The overlap swap end to end: the real supervisor, the real public port (proxy.ts) and real forked generations that
// run the real host assembly on one real SQLite file. Nothing here is faked but the models and the change trigger.
//
// What it proves: a swap under load answers every request, the database is held by one generation at a time, a
// generation that cannot prepare never reaches the database and never takes the port, and a SIGKILLed generation
// leaves a held request to be answered by its successor (structure 01, answer 4a).
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { readFileSync } from "node:fs";
import { appendFile, cp, mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createPortProxy, createSupervisor, isChildMessage, pageHashes, publishPage, type ChildProcess } from "@pivot/host";
import { waitUntil } from "@pivot/extension-api/testing";

import { builtPage, launchBrowser } from "../console/page.ts";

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
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// One generation per fork, with the IPC the supervisor speaks.
function world(dir: string, publicPort: number, options: { readonly drainMs?: number } = {}) {
  const names: string[] = [];
  const pids: number[] = [];
  const lines: string[] = [];
  let failNext = false;
  const spawn = ({ cause }: { cause: string }): ChildProcess => {
    const name = `generation ${names.length + 1}`;
    names.push(name);
    const args = [
      "--dir", dir, "--name", name,
      ...(cause === "swap" ? ["--standby"] : []),
      ...(failNext ? ["--fail-prepare"] : []),
      ...(options.drainMs === undefined ? [] : ["--drain-ms", String(options.drainMs)]),
    ];
    failNext = false;
    const child = fork(CHILD, args, { stdio: ["ignore", "inherit", "inherit", "ipc"], env: { ...process.env, PIVOT_PUBLIC_PORT: String(publicPort) } });
    pids.push(child.pid!);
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
  return { names, pids, lines, spawn, failOnce: () => void (failNext = true) };
}

test("a Console save keeps the PID, pins lazy assets and rolls a broken boot back only once", OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-page-"));
  const proxy = await createPortProxy({ port: 0, log: () => undefined, logError: () => undefined });
  const w = world(dir, proxy.port);
  let revision = 0;
  async function publish() {
    const staged = join(dir, "next");
    await cp(await builtPage(), staged, { recursive: true });
    await appendFile(join(staged, "app.css"), `\n:root { --revision: ${++revision}; }`);
    await appendFile(join(staged, "diagram.js"), `\n// revision ${revision}`);
    if (revision === 3) await appendFile(join(staged, "app.js"), "\n// failed download");
    await publishPage(staged, join(dir, "dist"), undefined, await pageHashes(staged));
  }
  const supervisor = createSupervisor({
    proxy, spawn: w.spawn, gate: async () => ({ ok: true, output: "", publish }),
    paused: () => false, delay: unrefSleep, log: (line) => w.lines.push(line), logError: (line) => w.lines.push(line),
  });
  t.after(async () => {
    await supervisor.stop();
    await proxy.close();
    await rm(dir, { recursive: true, force: true });
  });
  await publish();
  supervisor.start();
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const documents: string[] = [];
  page.on("request", (request) => { if (request.isNavigationRequest()) documents.push(request.url()); });
  const focus = async () => {
    const read = page.waitForResponse("**/app.js");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    assert.equal((await read).status(), 200);
  };
  const save = async () => {
    supervisor.changed("packages/console/src/index.css");
    await supervisor.idle();
    const replaced = page.waitForEvent("load");
    await focus();
    await focus();
    await replaced;
  };
  const url = `http://127.0.0.1:${proxy.port}/`;
  await page.goto(`${url}#/main`);
  const field = page.locator('.composer[data-view="main"] .composer-input');
  await field.fill("keep this draft");
  const initial = await page.evaluate(() => document.querySelector<HTMLScriptElement>("script[src]")!.src);
  const old = new URL("diagram.js", initial);
  assert.match(old.pathname, /^\/[a-f0-9]{64}\/diagram.js$/);
  const pid = w.pids[0]!;
  await save();
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--revision").trim() === "2");
  assert.equal(await field.inputValue(), "keep this draft");
  const retained = await fetch(old);
  assert.match(retained.headers.get("cache-control")!, /immutable/);
  assert.match(await retained.text(), /revision 1$/);
  await focus();
  await focus();
  assert.equal(documents.length, 2);
  const working = await page.evaluate(() => document.querySelector<HTMLScriptElement>("script[src]")!.src);
  await page.route("**/app.js?v=*", (route) => route.request().url() === working ? route.continue() : route.abort());
  await save();
  await waitUntil(() => documents.length >= 4, "rollback", { ms: 9000, pollMs: 25 });
  assert.equal(await field.inputValue(), "keep this draft");
  assert.equal(await page.evaluate(() => document.querySelector<HTMLScriptElement>("script[src]")!.src), working);
  await focus();
  await focus();
  assert.equal(documents.length, 4);
  assert.deepEqual(w.pids, [pid]);
  process.kill(pid, 0);
  t.diagnostic(`pid ${pid}, ${revision} builds, ${documents.length} documents including rollback`);
  await page.close();
});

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

// #705: the port held connections for as long as a handover took, and nothing bounded it. The budget ends the wait:
// the client is answered the retryable 503 at the budget, and the generation that was serving takes the port back.
test("a handover past its hold budget answers the retryable 503 and leaves the old generation serving", OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-budget-"));
  const proxy = await createPortProxy({ port: 0, log: () => undefined, logError: () => undefined });
  // The generation that serves drains slowly: more work in flight than the budget allows a client to wait for.
  const w = world(dir, proxy.port, { drainMs: 60_000 });
  const supervisor = createSupervisor({
    proxy,
    spawn: w.spawn,
    gate: async () => ({ ok: true, output: "" }),
    paused: () => false,
    delay: unrefSleep,
    holdBudgetMs: 1_500,
    log: (line) => void w.lines.push(line),
    logError: (line) => void w.lines.push(`ERR ${line}`),
  });

  try {
    supervisor.start();
    await until("the first generation to open", async () => (await get(proxy.port, "/api/health")).status === 200);

    // A client keeps asking through the handover, as a page does.
    let asking = true;
    const answers: (Answer & { readonly at: number })[] = [];
    const load = (async () => {
      while (asking) {
        const answer = await get(proxy.port, "/api/health");
        answers.push({ ...answer, at: Date.now() });
        await sleep(5);
      }
    })();

    const changedAt = Date.now();
    supervisor.changed("packages/core/src/runtime.ts");
    await supervisor.idle();
    await sleep(50);
    asking = false;
    await load;

    assert.ok(answers.length > 5, `the load ran (${answers.length} requests)`);
    const answered = answers.filter((answer) => answer.status !== 200);
    assert.ok(answered.length > 0, "the handover answered at least one request while no generation could take it");
    for (const answer of answered) {
      assert.equal(answer.status, 503, `a request failed with ${answer.status}: ${answer.body}`);
      assert.equal(answer.stall, "handover", "and it says retry: the handover passed its budget rather than the host being down");
    }
    assert.ok(w.lines.some((line) => line.includes("hold budget")), "the supervisor logged the budget it passed");

    // The generation that was serving kept the database and took the port back: the swap was cut, not completed.
    assert.equal((await get(proxy.port, "/api/health")).status, 200, "the old generation serves again");
    assert.deepEqual(
      databaseLog(dir).filter((line) => line.startsWith("open")),
      ["open generation 1"],
      "the database never changed hands",
    );
    assert.equal(w.names.length, 2, "one candidate was started, and stopped");
    await until("the candidate to be gone", () => w.pids.length === 2 && !alive(w.pids[1]!));
    let held = 0;
    for (const answer of answered) held = Math.max(held, answer.at - changedAt);
    t.diagnostic(`${answers.length} requests, ${answered.length} answered 503 handover, the last ${held} ms after the change, budget 1500 ms`);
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
