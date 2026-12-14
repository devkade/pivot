// #59: exercise the real shell runner and observe the output delivered across the tool API.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { CORE_EXTENSION_NAMES } from "@pivot/extension-api";
import { shellRunner } from "../src/shell-runner.ts";

const CAP = 50 * 1024;
const burst = "head -c 131072 /dev/zero | tr '\\000' x; printf 'command-finished\\n' > finished";

async function shell(t: TestContext, options: { now?: () => number; backgroundSeconds?: number; refuse?: boolean } = {}) {
  const jobsDir = await mkdtemp(join(tmpdir(), "pivot-main-output-"));
  t.after(() => rm(jobsDir, { recursive: true, force: true }));
  const tool = shellRunner(createBashTool(), { backgroundSeconds: options.backgroundSeconds ?? 5, jobsDir, env: { PATH: process.env.PATH ?? "" } });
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

test("a silent signal exit keeps the captured output empty for structured callers", async (t) => {
  const { run } = await shell(t);
  const result = await run({ command: "kill -TERM $$" });
  assert.equal(result.isError, true);
  assert.deepEqual(result.output, [{ type: "text", text: "(no output, exit 143)" }]);
  assert.deepEqual(result.structuredOutput, { output: "", truncated: false, exitCode: 143 });
});

test("the runner bounds a burst in a poll, reports truncation, and lets the command finish", async (t) => {
  const { chunks, jobsDir, run } = await shell(t);
  const result = await run({ command: burst });
  const streamedBytes = Buffer.byteLength(chunks.join(""));
  assert.ok(streamedBytes <= CAP, `streamed ${streamedBytes} bytes instead of at most ${CAP}`);
  assert.match(chunks.join(""), /output truncated at 50 KiB/i);
  assert.deepEqual(result.structuredOutput, { output: chunks.join(""), truncated: true, exitCode: 0 });
  assert.equal(await readFile(join(jobsDir, "finished"), "utf8"), "command-finished\n");
});

test("a detached command caps its actual file even after the call returns", { timeout: 10_000 }, async (t) => {
  let ticks = 0;
  const { jobsDir, run } = await shell(t, { now: () => ticks++ * 1000, backgroundSeconds: 1 });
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

test("the runner checks cancellation before reading pending output", async (t) => {
  const { chunks, run } = await shell(t);
  await assert.rejects(run({ command: "echo pending; sleep 3" }, { ...BACKGROUND_CONTEXT, abortSignal: AbortSignal.abort() }), /command was aborted/);
  assert.deepEqual(chunks, []);
});

test("a command finishes even if a background descendant still has stdout open", async (t) => {
  const { chunks, run } = await shell(t);
  const result = await run({ command: "sleep 2 & echo ready", timeout: 1 });
  assert.equal(result.isError, undefined);
  assert.equal(chunks.join(""), "ready\n");
});

test("a background descendant can write stdout after the call returns (#101)", async (t) => {
  const { chunks, jobsDir, run } = await shell(t);
  const result = await run({
    command: `(
      for i in {1..100}; do
        if [ -f go ]; then
          printf 'late output\\n' && printf 'wrote stdout\\n' > child-status
          exit
        fi
        sleep 0.05
      done
    ) & echo ready`,
    // No deadline for this one: the deadline belongs to the command and its process group, so a `cmd &` descendant that
    // is still working when it fires goes with it. #101 is about the call letting go, not about the deadline.
    timeout: 0,
  });
  assert.equal(result.isError, undefined);
  await writeFile(join(jobsDir, "go"), "");
  await t.waitFor(async () => assert.equal(await readFile(join(jobsDir, "child-status"), "utf8"), "wrote stdout\n"));
  assert.equal(chunks.join(""), "ready\n");
});

test("the runner keeps all output that exactly fits the capture budget", async (t) => {
  const { chunks, run } = await shell(t);
  const result = await run({ command: `head -c ${CAP} /dev/zero | tr '\\000' x` });
  assert.deepEqual(result.structuredOutput, { output: "x".repeat(CAP), truncated: false, exitCode: 0 });
  assert.equal(chunks.join("").length, CAP);
});

test("a deadline keeps output that exactly fills what its notice leaves", async (t) => {
  // The command fills everything but the killed notice, so the cap is exact and nothing is due to be dropped. Counting
  // that notice in the fit check as well as in the budget spends it twice and truncates a result that fits.
  const killed = "\n[killed at 1 s, the timeout of the call]\n";
  const budget = CAP - killed.length;
  const { chunks, run } = await shell(t);
  const result = await run({ command: `head -c ${budget} /dev/zero | tr '\\000' x; sleep 20`, timeout: 1 });
  const info = result.structuredOutput as { output: string; truncated: boolean; exitCode: number };
  assert.equal(result.isError, true);
  assert.equal(info.truncated, false, "the result fits, so nothing was dropped");
  assert.equal(info.exitCode, 124);
  assert.equal(chunks.join(""), "x".repeat(budget) + killed, "no truncation notice, and no retained tail lost behind it");
});

test("#105: the runner stops and removes a command when the core refuses adoption", { timeout: 10_000 }, async (t) => {
  const { attempts, run } = await shell(t, { backgroundSeconds: 1, refuse: true });
  const result = await run({ command: "echo not-adopted; sleep 30" });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.output), /so it was stopped: job adoption refused/);
  assert.equal(attempts.length, 1);
  const { pid, out, exit } = attempts[0]!;
  await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }));
  await assert.rejects(stat(out), { code: "ENOENT" });
  await assert.rejects(stat(exit), { code: "ENOENT" });
});
