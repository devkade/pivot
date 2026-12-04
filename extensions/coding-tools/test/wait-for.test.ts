import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { compile } from "@earendil-works/pi-schema";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";

async function fixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "pivot-wait-for-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const tool = pivotExtension.create({}, createFakeHostServices({ entryId: "tool-wait-for", agentHome: join(cwd, "home") })).agent?.durable.tools?.[0];
  assert.equal(tool?.name, "wait_for");
  const check = compile(tool.parameters).check;
  const api = { env: new NodeExecutionEnv({ cwd }) };
  return {
    cwd,
    async run(args: unknown, context = BACKGROUND_CONTEXT) {
      if (!check(args)) throw new TypeError("Invalid wait_for parameters");
      const result = await tool.execute(args, api as never, context);
      assert.ok("output" in result);
      return result.output?.map((part) => part.type === "text" ? part.text : "").join("");
    },
  };
}

test("wait_for notices a relative file within one interval of creation", async (t) => {
  const { cwd, run } = await fixture(t);
  const waiting = run({ path: "ready", interval_seconds: 0.08, timeout_seconds: 0.7 });
  await delay(25);
  const beforeWrite = performance.now();
  await writeFile(join(cwd, "ready"), "");
  assert.match((await waiting) ?? "", /^Condition met after \d+ ms/);
  assert.ok(performance.now() - beforeWrite < 100, "one interval plus scheduler tolerance");
});

test("wait_for retries commands in the bash cwd and environment and reports only the last output tail", async (t) => {
  const { cwd, run } = await fixture(t);
  const output = await run({
    command: 'if [[ ! -f probed ]]; then : > probed; echo first-attempt; exit 1; fi; printf "%-9000s" old-prefix; printf "\\nHOME=%s\\n" "$HOME" >&2',
    interval_seconds: 0.01,
    timeout_seconds: 0.7,
  });
  assert.match(output ?? "", /^Condition met after \d+ ms/);
  assert.ok(output?.endsWith(`HOME=${join(cwd, "home")}\n`));
  assert.doesNotMatch(output ?? "", /first-attempt|old-prefix/);
  assert.ok(output!.length < 9_000);
});

test("wait_for ends a running probe at the deadline and reports its last output", async (t) => {
  const { run } = await fixture(t);
  const start = performance.now();
  const output = await run({ command: "echo still-starting; sleep 2", timeout_seconds: 0.18 });
  assert.match(output ?? "", /^Condition not met after \d+ ms \(deadline reached\)/);
  assert.match(output ?? "", /still-starting/);
  assert.ok(performance.now() - start >= 165 && performance.now() - start < 500);
});

test("wait_for abort interrupts both an active command and the wait between checks", async (t) => {
  const { run } = await fixture(t);
  for (const condition of [{ command: "sleep 2" }, { path: "missing" }]) {
    const controller = new AbortController();
    const start = performance.now();
    const waiting = run({ ...condition, interval_seconds: 1, timeout_seconds: 2 }, withAbortSignal(controller.signal, BACKGROUND_CONTEXT));
    const stopped = assert.rejects(waiting, { name: "AbortError" });
    await delay(60);
    controller.abort();
    await stopped;
    assert.ok(performance.now() - start < 400);
  }
});

test("wait_for rejects missing, conflicting, blank and out-of-range arguments at the tool boundary", async (t) => {
  const { run } = await fixture(t);
  for (const args of [
    { timeout_seconds: 1 }, { command: "true", path: "ready", timeout_seconds: 1 },
    { path: " ", timeout_seconds: 1 }, { command: "", timeout_seconds: 1 }, { path: "ready" },
    { path: "ready", timeout_seconds: 0 }, { path: "ready", timeout_seconds: 601 },
    { path: "ready", timeout_seconds: 1, interval_seconds: 0 }, { path: "ready", timeout_seconds: 1, interval_seconds: 61 },
  ]) await assert.rejects(run(args), TypeError);
});
