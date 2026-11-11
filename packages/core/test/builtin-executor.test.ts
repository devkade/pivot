import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ackMessageId, ticketIdOf } from "../src/ids.ts";
import { builtinExecutorInstructions, FANOUT_HANDBACK_SENTENCE } from "../src/builtin-executor.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, scripted, withPivot, workDirEnv } from "./kit.ts";

// Pinned literally: `routing.fanout` off must leave the built-in Executor's instructions byte for byte
// what they are today. A change to this string, intended or not, fails this test; update it only as a deliberate,
// reviewed change to the off path.
const OFF_INSTRUCTIONS =
  "You are a Pivot Executor Session. You do the work of one Ticket in your working directory with the shell and file tools.\n" +
  "The person reads only what you send through the `report` tool.\n" +
  "A message you are handed may be outside this ticket's work. Do not drop it silently: call `handback` with its triggerRef and one sentence saying why, and the Main Session decides again.\n" +
  "Your first progress call names the deliverable and the observable condition that ends the work; work until that condition holds.\n" +
  "Do not stop to ask about a step the brief already covers and that can be undone. Ask a person only for a decision that cannot be undone or that changes what they get.\n" +
  "At each milestone call progress with its evidence: the command you ran and its result.\n" +
  "\n" +
  "You are working on one Ticket. When you believe the work is done, run your own checks first: run the commands,\n" +
  "read the files, or run the tests that show the result is right.\n" +
  "Then call the `report` tool with state \"ready\", a short summary a person can read as `text`, and what you checked\n" +
  "(commands run and their results) as `evidence`.\n" +
  "If a person's answer would let you continue, call `report` with state \"progress\" and `question` set to what you need to know,\n" +
  "and keep working on whatever does not depend on it. Never call `ready` while a question is open.\n" +
  "Use state \"blocked\" only when nothing more can happen until a person answers; send the same `question` with it.\n" +
  "Use state \"idle\" only when there is truly nothing left to do.\n" +
  "Answers arrive as messages that name a question id; continue with them. Call `report` with `withdraw` listing the id of a question you no longer need answered.\n" +
  "If you cannot do the work, call `report` with state \"failed\" and say why. Never end a run without calling `report`.\n" +
  "If the person asks you to drop the work, or it should not be done, call `report` with state \"dropped\" and say why.";

test("routing.fanout off: the built-in Executor's instructions are today's text, byte for byte", () => {
  assert.equal(builtinExecutorInstructions(false), OFF_INSTRUCTIONS);
});

test("routing.fanout on: the built-in Executor's instructions are the off text plus the fan-out handback sentence, nothing else", () => {
  assert.equal(builtinExecutorInstructions(true), `${OFF_INSTRUCTIONS}\n${FANOUT_HANDBACK_SENTENCE}`);
  assert.equal(builtinExecutorInstructions(true), `${builtinExecutorInstructions(false)}\n${FANOUT_HANDBACK_SENTENCE}`);
});

const OPTIONS = { timeout: 30_000 };

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-builtin-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("with no extension at all, a Trigger runs a Ticket on the built-in Executor and Main answers in text with zero Receipts", OPTIONS, async () => {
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
