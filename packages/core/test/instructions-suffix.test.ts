import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { test } from "node:test";
import { appendInstructions, MAIN_INSTRUCTIONS } from "../src/messages.ts";
import { builtinExecutorInstructions } from "../src/builtin-executor.ts";
import { ticketIdOf } from "../src/ids.ts";
import { CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

test("appendInstructions leaves the base string byte for byte when the suffix is absent or empty", () => {
  assert.equal(appendInstructions(MAIN_INSTRUCTIONS, undefined), MAIN_INSTRUCTIONS);
  assert.equal(appendInstructions(MAIN_INSTRUCTIONS, ""), MAIN_INSTRUCTIONS);
});

test("appendInstructions appends the suffix after the base text, separated by a blank line", () => {
  const suffix = "Operator-written text from a file.";
  assert.equal(appendInstructions(MAIN_INSTRUCTIONS, suffix), `${MAIN_INSTRUCTIONS}\n\n${suffix}`);
});

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-instructions-suffix-"));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("with no suffix configured, Main's and the built-in Executor's stored instructions are unchanged, byte for byte", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    await withPivot({ main: mainThatAnswersInText(), builtin, env: workDirEnv, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await probe.mainIdle();
      assert.equal(await probe.mainInstructions(), MAIN_INSTRUCTIONS);
      assert.equal(await probe.executorInstructions(ticketId), builtinExecutorInstructions(false));
    });
  });
});

test("mainInstructionsSuffix and executorInstructionsSuffix are appended after the core text, never replacing it", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const mainSuffix = "The operator's SOUL.md and MAIN.md, composed by the host.";
    const executorSuffix = "The operator's SOUL.md and EXECUTOR.md, composed by the host.";
    await withPivot(
      { main: mainThatAnswersInText(), builtin, env: workDirEnv, messengerless: true, mainInstructionsSuffix: mainSuffix, executorInstructionsSuffix: executorSuffix },
      async ({ core, probe }) => {
        await core.receive(consoleTrigger("m1", "please write hello.txt"));
        await probe.mainIdle();
        assert.equal(await probe.mainInstructions(), `${MAIN_INSTRUCTIONS}\n\n${mainSuffix}`);
        assert.equal(await probe.executorInstructions(ticketId), `${builtinExecutorInstructions(false)}\n\n${executorSuffix}`);
      },
    );
  });
});

test("Main's instructions follow the suffix of the latest open: an edited SOUL.md reaches Main after a restart", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const path = join(dir, "pivot.sqlite");
    const first = "First suffix.";
    const second = "Second suffix.";
    const run = async (suffix: string) =>
      withPivot({ main: mainThatAnswersInText(), storage: await openNodeSqliteStorage(path), builtin, messengerless: true, mainInstructionsSuffix: suffix }, ({ probe }) =>
        probe.mainInstructions(),
      );
    assert.equal(await run(first), `${MAIN_INSTRUCTIONS}\n\n${first}`);
    assert.equal(await run(second), `${MAIN_INSTRUCTIONS}\n\n${second}`);
  });
});
