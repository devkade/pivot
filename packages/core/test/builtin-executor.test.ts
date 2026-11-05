import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ackMessageId, ticketIdOf } from "../src/ids.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, scripted, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-builtin-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("with no plugin at all, a Trigger runs a Ticket on the built-in Executor and Main answers in text with zero Receipts", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const main = mainThatAnswersInText();
    const exec = scripted((last) =>
      last.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: "hello.txt written", evidence: "cat hello.txt printed hi" }),
    );
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main, exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe, execFaux }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();

      const messages = await probe.mainMessages();
      assert.ok(
        messages.some((message) => message.role === "assistant" && message.text.includes("The result: hello.txt written")),
        "the result text is in the Main conversation",
      );
      assert.deepEqual(await probe.pendingReceipts(), [], "no Receipt is pending");
      assert.equal(await core.read({ kind: "receipt", messageId: ackMessageId(ticketId) }), undefined, "no ack Receipt exists");

      const view = await core.read({ kind: "ticket", ticketId });
      assert.equal(view?.stage, "completed");
      assert.equal(view?.outcome?.text, "hello.txt written");
      assert.equal(view?.outcome?.evidence, "cat hello.txt printed hi");
      assert.equal(await probe.sealed(ticketId), true, "the Executor conversation is sealed");
      assert.equal(execFaux.state.callCount, 2, "one model call for the report, one for the closing answer");
      assert.ok(existsSync(join(builtin.workRoot, ticketId)), "the host's ExecutionEnv mapping made the Ticket's work directory");
    });
  });
});

test("the built-in Executor's shell has HOME at the agent home and inherits no process secret", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const main = mainThatAnswersInText();
    const exec = scripted((last, index) => {
      if (index === 0) return call("bash", { command: `printf '%s|%s' "$HOME" "\${PIVOT_TEST_SECRET-unset}"` });
      if (index === 1) return call("report", { state: "ready", text: "probed", evidence: last.text });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    process.env.PIVOT_TEST_SECRET = "must-not-leak";
    try {
      await withPivot({ main, exec, builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
        await core.receive(consoleTrigger("m1", "probe the shell"));
        await telemetry.waitEnded("pivot.ticket");
        await probe.mainIdle();
        const evidence = (await core.read({ kind: "ticket", ticketId }))?.outcome?.evidence ?? "";
        assert.ok(evidence.includes(`${builtin.agentHome}|unset`), `the shell saw ${JSON.stringify(evidence)}`);
        assert.ok(!evidence.includes("must-not-leak"));
      });
    } finally {
      delete process.env.PIVOT_TEST_SECRET;
    }
  });
});

test("opening a core with neither an Executor entry nor a built-in Executor fails", OPTIONS, async () => {
  await assert.rejects(withPivot({ main: scripted(() => say("ok")), messengerless: true }, async () => {}), /No Executor/);
});
