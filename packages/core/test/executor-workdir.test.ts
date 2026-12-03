import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExecutorContext } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../src/ids.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, scripted, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-workdir-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function until(holds: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

// A release verification found a Ticket file landing in the work root, one level above the
// Ticket's own directory. Relative paths resolve against the conversation's cwd, so this is the real surface a model's
// `write` call takes.
test("a Ticket's work lands in its own directory, never in the work root", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const exec = scripted((last, index) => {
      if (index === 0) return call("write", { path: "hello.txt", content: "hi\n" });
      if (index === 1) return call("report", { state: "ready", text: "hello.txt written", evidence: last.text });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, codingTools: [{ tool: "write" }, { tool: "edit" }, { tool: "read" }], env: workDirEnv, telemetry, messengerless: true }, async ({ core }) => {
      await core.receive(consoleTrigger("m1", "write hello.txt containing hi"));
      await telemetry.waitFor(async () => existsSync(join(builtin.workRoot, ticketId, "hello.txt")) || existsSync(join(builtin.workRoot, "hello.txt")), "hello.txt somewhere");
      assert.ok(existsSync(join(builtin.workRoot, ticketId, "hello.txt")), "the file is inside the Ticket's own directory");
      assert.equal(existsSync(join(builtin.workRoot, "hello.txt")), false, "nothing landed in the work root, one level above the Ticket");
    });
  });
});

// `bash` has no path argument to confine (brief 07's residual item 3): it cannot be sandboxed by a path check the way
// write/edit are, so the one guarantee it gets is the cwd its shell starts in, already the Ticket's own directory
// through `cwd: profile.workDir` (ticket-task.ts), before this issue's prompt-text fix ever runs.
test("the built-in Executor's bash tool starts in the Ticket's own directory, not the shared work root", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const exec = scripted((last, index) => {
      if (index === 0) return call("bash", { command: "pwd" });
      if (index === 1) return call("report", { state: "ready", text: "checked cwd", evidence: last.text });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core }) => {
      await core.receive(consoleTrigger("m1", "where are you"));
      await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
      const evidence = (await core.read({ kind: "ticket", ticketId }))?.outcome?.evidence ?? "";
      assert.match(evidence, new RegExp(join(builtin.workRoot, ticketId)), `bash's cwd is the Ticket's own directory: ${JSON.stringify(evidence)}`);
    });
  });
});

// The owner, 2026-11-19: Executors edit files outside their Ticket (a worktree, the shared checkout, the agent's own
// AGENTS.md) as part of the work, and a refused `edit` pushed them onto `sed`/`cat` through an unconfined `bash`. Only
// Main's file tools stay confined to its cwd; an Executor's write and edit reach any path its shell can.
test("the built-in Executor's file tools write and edit outside the Ticket's directory", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const absolute = join(dir, "elsewhere.txt");
    const exec = scripted((last, index) => {
      if (index === 0) return call("write", { path: "../relative.txt", content: "hi\n" });
      if (index === 1) return call("write", { path: absolute, content: "hi\n" });
      if (index === 2) return call("edit", { path: absolute, edits: [{ oldText: "hi", newText: "edited" }] });
      if (index === 3) return call("report", { state: "ready", text: "written", evidence: last.text });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, codingTools: [{ tool: "write" }, { tool: "edit" }, { tool: "read" }], env: workDirEnv, telemetry, messengerless: true }, async ({ core }) => {
      await core.receive(consoleTrigger("m1", "write outside"));
      await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
      assert.equal(readFileSync(join(builtin.workRoot, "relative.txt"), "utf8"), "hi\n", "a ../ path lands where it points");
      assert.equal(readFileSync(absolute, "utf8"), "edited\n", "an absolute path is written and then edited");
    });
  });
});

test("Main's file tools still refuse a path that escapes its working directory", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const absolute = join(dir, "absolute.txt");
    const outside = join(dir, "outside.txt");
    writeFileSync(outside, "kept\n");
    const results: string[] = [];
    const main = scripted((last, index) => {
      if (index > 0) results.push(last.text);
      if (index === 0) return call("write", { path: absolute, content: "hi\n" });
      if (index === 1) return call("write", { path: "../relative.txt", content: "hi\n" });
      if (index === 2) return call("edit", { path: outside, edits: [{ oldText: "kept", newText: "edited" }] });
      return say("done");
    });
    const codingTools = [{ tool: "write", scope: "main" }, { tool: "edit", scope: "main" }] as const;
    await withPivot({ main, exec: scripted(() => say("unused")), builtin, codingTools, env: workDirEnv, messengerless: true }, async ({ core }) => {
      await core.receive(consoleTrigger("m1", "write outside"));
      await until(() => results.length >= 3, "Main's three results");
      assert.equal(existsSync(absolute), false, "Main's absolute write did not land");
      assert.equal(existsSync(join(dir, "relative.txt")), false, "Main's ../ write did not land");
      assert.equal(readFileSync(outside, "utf8"), "kept\n", "Main's edit left the outside file as it was");
      for (const result of results) assert.match(result, /outside this session's working directory/, `Main was told why: ${JSON.stringify(result)}`);
    });
  });
});

// The other shape: an external Executor gets the same directory from its context, and the core makes it before `start`
// so an Executor's first write has somewhere to land.
test("an external Executor gets its Ticket's workDir, created before start", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const seen: { workDir?: string; existedAtStart?: boolean; ticketId?: string } = {};
    const extension = createFakeExecutor({ name: "external" });
    const recording: typeof extension = {
      ...extension,
      async start(assignment, context: ExecutorContext) {
        seen.workDir = context.workDir;
        seen.ticketId = context.ticketId;
        seen.existedAtStart = existsSync(context.workDir);
        await extension.start(assignment, context);
      },
    };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    await withPivot({ main: mainThatAnswersInText(), executor: recording, builtin, messengerless: true }, async ({ core }) => {
      await core.receive(consoleTrigger("m1", "say hi"));
      await until(() => seen.workDir !== undefined, "the Executor's start");
      assert.equal(seen.ticketId, ticketId);
      assert.equal(seen.workDir, join(builtin.workRoot, ticketId), "the context names this Ticket's own directory");
      assert.equal(seen.existedAtStart, true, "the directory exists before the Executor is told to start");
    });
  });
});
