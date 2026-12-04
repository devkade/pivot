// #59: exercise Main's real shell runner and observe the output delivered across the tool API.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { CORE_EXTENSION_NAMES } from "@pivot/extension-api";
import { mainShell } from "../src/main-shell.ts";

const CAP = 50 * 1024;
const burst = "head -c 131072 /dev/zero | tr '\\000' x; printf 'command-finished\\n' > finished";

async function shell(t: TestContext, options: { now?: () => number; limitSeconds?: number; refuse?: boolean } = {}) {
  const jobsDir = await mkdtemp(join(tmpdir(), "pivot-main-output-"));
  t.after(() => rm(jobsDir, { recursive: true, force: true }));
  const tool = mainShell(createBashTool(), { limitSeconds: options.limitSeconds ?? 5, jobsDir, env: { PATH: process.env.PATH ?? "" } });
  const chunks: string[] = [];
  const attempts: { pid: number; out: string; exit: string }[] = [];
  const api = {
    agent: async () => ({ extensions: [{ name: CORE_EXTENSION_NAMES.main }], cwd: jobsDir }),
    now: options.now ?? Date.now,
    watchDoc: async () => undefined,
    output: (text: string) => chunks.push(text),
    retainedOutput: () => ({ text: chunks.join(""), truncated: false }),
    executeTool: async (_name: string, args: (typeof attempts)[number]) => {
      attempts.push(args);
      t.after(() => {
        try {
          process.kill(-args.pid, "SIGKILL");
        } catch {
          // The test command already ended.
        }
      });
      if (options.refuse) return { isError: true, diagnostics: [{ severity: "error", message: "job adoption refused" }] };
      return { structuredOutput: { jobId: "j1" } };
    },
  };
  return {
    attempts,
    chunks,
    jobsDir,
    run: (args: { command: string; timeout?: number }, context = BACKGROUND_CONTEXT) => tool.execute(args, api as never, context),
  };
}

test("Main bounds a burst in a poll, reports truncation, and lets the command finish", async (t) => {
  const { chunks, jobsDir, run } = await shell(t);
  const result = await run({ command: burst });
  const streamedBytes = Buffer.byteLength(chunks.join(""));
  assert.ok(streamedBytes <= CAP, `streamed ${streamedBytes} bytes instead of at most ${CAP}`);
  assert.match(chunks.join(""), /output truncated at 50 KiB/i);
  assert.deepEqual(result.structuredOutput, { output: chunks.join(""), truncated: true, exitCode: 0 });
  assert.equal(await readFile(join(jobsDir, "finished"), "utf8"), "command-finished\n");
});

test("a detached Main command caps its actual file even after the call returns", { timeout: 10_000 }, async (t) => {
  let ticks = 0;
  const { jobsDir, run } = await shell(t, { now: () => ticks++ * 1000, limitSeconds: 1 });
  const result = await run({ command: `until [ -f go ]; do sleep 0.05; done; ${burst}` });
  const info = result.structuredOutput;
  assert.ok(info !== null && typeof info === "object" && !Array.isArray(info));
  assert.equal(typeof info.capturedOutputPath, "string");
  const out = String(info.capturedOutputPath);
  await writeFile(join(jobsDir, "go"), "");
  await t.waitFor(async () => assert.equal(await readFile(join(jobsDir, "finished"), "utf8"), "command-finished\n"));
  await t.waitFor(async () => {
    assert.equal((await stat(out)).size, CAP);
    assert.match(await readFile(out, "utf8"), /output truncated at 50 KiB/i);
  });
});

test("Main checks the deadline before reading pending output", async (t) => {
  const { chunks, run } = await shell(t, { now: () => 0 });
  const result = await run({ command: "echo pending; sleep 3", timeout: 0 });
  assert.deepEqual(chunks, []);
  assert.equal(result.isError, true);
});

test("Main checks cancellation before reading pending output", async (t) => {
  const { chunks, run } = await shell(t);
  await assert.rejects(run({ command: "echo pending; sleep 3" }, { ...BACKGROUND_CONTEXT, abortSignal: AbortSignal.abort() }), /command was aborted/);
  assert.deepEqual(chunks, []);
});

test("a Main command finishes even if a background descendant still has stdout open", async (t) => {
  const { chunks, run } = await shell(t);
  const result = await run({ command: "sleep 2 & echo ready", timeout: 1 });
  assert.equal(result.isError, undefined);
  assert.equal(chunks.join(""), "ready\n");
});

// #101 asked what a descendant's life is once its command ends; it ends with the command, as an Executor's does.
test("a background descendant stops when its Main command ends", async (t) => {
  const { chunks, jobsDir, run } = await shell(t);
  const result = await run({ command: "sleep 30 >/dev/null 2>&1 & echo $! > pid; echo ready", timeout: 1 });
  assert.equal(result.isError, undefined);
  assert.equal(chunks.join(""), "ready\n");
  const pid = Number(await readFile(join(jobsDir, "pid"), "utf8"));
  // `ps` rather than `kill(pid, 0)`, which also finds a zombie no one has reaped yet.
  const running = (): boolean => /^\s*[^Z\s]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout);
  await t.waitFor(() => assert.equal(running(), false, "the descendant was stopped"), { timeout: 5000, interval: 50 });
});

test("Main keeps all output that exactly fits the capture budget", async (t) => {
  const { chunks, run } = await shell(t);
  const result = await run({ command: `head -c ${CAP} /dev/zero | tr '\\000' x` });
  assert.deepEqual(result.structuredOutput, { output: "x".repeat(CAP), truncated: false, exitCode: 0 });
  assert.equal(chunks.join("").length, CAP);
});

test("#105: Main stops and removes a command when the core refuses adoption", { timeout: 10_000 }, async (t) => {
  const { attempts, run } = await shell(t, { limitSeconds: 1, refuse: true });
  const result = await run({ command: "echo not-adopted; sleep 30" });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.output), /so it was stopped: job adoption refused/);
  assert.equal(attempts.length, 1);
  const { pid, out, exit } = attempts[0]!;
  await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }));
  await assert.rejects(stat(out), { code: "ENOENT" });
  await assert.rejects(stat(exit), { code: "ENOENT" });
});
