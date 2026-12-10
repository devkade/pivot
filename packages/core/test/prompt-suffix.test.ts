import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { test } from "node:test";
import { appendPrompt, MAIN_PROMPT, workDirText } from "../src/messages.ts";
import { builtinExecutorPrompt } from "../src/builtin-executor.ts";
import { readSkill } from "../src/prompt-files.ts";
import { ticketIdOf } from "../src/ids.ts";
import { CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

test("appendPrompt leaves the base string byte for byte when the suffix is absent or empty", () => {
  assert.equal(appendPrompt(MAIN_PROMPT, undefined), MAIN_PROMPT);
  assert.equal(appendPrompt(MAIN_PROMPT, ""), MAIN_PROMPT);
});

test("appendPrompt appends the suffix after the base text, separated by a blank line", () => {
  const suffix = "Person-written text from a file.";
  assert.equal(appendPrompt(MAIN_PROMPT, suffix), `${MAIN_PROMPT}\n\n${suffix}`);
});

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-prompt-suffix-"));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("with no suffix configured, Main's stored prompt is unchanged byte for byte; the Executor's gains only its Ticket's directory", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    await withPivot({ main: mainThatAnswersInText(), builtin, env: workDirEnv, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await probe.mainIdle();
      assert.equal(await probe.mainPrompt(), MAIN_PROMPT);
      assert.equal(await probe.executorPrompt(ticketId), `${builtinExecutorPrompt()}\n\n${workDirText(join(builtin.workRoot, ticketId))}`);
    });
  });
});

test("mainPromptSuffix and executorPromptSuffix are appended after the core text, never replacing it", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const mainSuffix = "The person's SOUL.md and MAIN.md, composed by the host.";
    const executorSuffix = "The person's SOUL.md and EXECUTOR.md, composed by the host.";
    await withPivot(
      { main: mainThatAnswersInText(), builtin, env: workDirEnv, messengerless: true, mainPromptSuffix: mainSuffix, executorPromptSuffix: executorSuffix },
      async ({ core, probe }) => {
        await core.receive(consoleTrigger("m1", "please write hello.txt"));
        await probe.mainIdle();
        assert.equal(await probe.mainPrompt(), `${MAIN_PROMPT}\n\n${mainSuffix}`);
        assert.equal(
          await probe.executorPrompt(ticketId),
          `${builtinExecutorPrompt()}\n\n${workDirText(join(builtin.workRoot, ticketId))}\n\n${executorSuffix}`,
        );
      },
    );
  });
});

test("reconfigure moves Main's prompt at once and reaches the next Ticket's Executor, not the one already running", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const first = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const second = ticketIdOf(CONSOLE_SOURCE, "m2", 0);
    await withPivot(
      { main: mainThatAnswersInText(), builtin, env: workDirEnv, messengerless: true, mainPromptSuffix: "before", executorPromptSuffix: "executor before" },
      async ({ core, pivot, probe }) => {
        await core.receive(consoleTrigger("m1", "first job"));
        await probe.mainIdle();
        assert.equal(await probe.mainPrompt(), `${MAIN_PROMPT}\n\nbefore`);
        await pivot.reconfigure({ mainPromptSuffix: "after", executorPromptSuffix: "executor after" });
        assert.equal(await probe.mainPrompt(), `${MAIN_PROMPT}\n\nafter`);
        await core.receive(consoleTrigger("m2", "second job"));
        await probe.mainIdle();
        const executorText = async (ticketId: string): Promise<string> => (await probe.executorPrompt(ticketId)) ?? "";
        assert.match(await executorText(second), /executor after$/);
        assert.match(await executorText(first), /executor before$/);
      },
    );
  });
});

test("reconfigure without prompt fields leaves the stored prompts byte for byte", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), builtin, messengerless: true, mainPromptSuffix: "kept" }, async ({ pivot, probe }) => {
      await pivot.reconfigure({ thinkingLevel: "high" });
      assert.equal(await probe.mainPrompt(), `${MAIN_PROMPT}\n\nkept`);
    });
  });
});

test("Main's prompt follows the suffix of the latest open: an edited role file reaches Main after a restart", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const path = join(dir, "pivot.sqlite");
    const first = "First suffix.";
    const second = "Second suffix.";
    const run = async (suffix: string) =>
      withPivot({ main: mainThatAnswersInText(), storage: await openNodeSqliteStorage(path), builtin, messengerless: true, mainPromptSuffix: suffix }, ({ probe }) =>
        probe.mainPrompt(),
      );
    assert.equal(await run(first), `${MAIN_PROMPT}\n\n${first}`);
    assert.equal(await run(second), `${MAIN_PROMPT}\n\n${second}`);
  });
});

test("the built-in planning skill reaches Main even with a custom base prompt and suffix", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), builtin, messengerless: true, mainPrompt: "Custom Main base", mainPromptSuffix: "Instance context" }, async ({ probe }) => {
      const body = readSkill("pivot-plan");
      assert.equal(await probe.mainPrompt(), `Custom Main base\n\n${body}\n\nInstance context`);
      assert.doesNotMatch(await probe.mainPrompt() ?? "", /^name: pivot-plan$/m);
    });
  });
});
