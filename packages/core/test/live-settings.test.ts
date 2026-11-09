import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { test } from "node:test";
import { ticketIdOf } from "../src/ids.ts";
import { CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-live-settings-"));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const builtinIn = (dir: string, maxTurns?: number) => ({ workRoot: join(dir, "work"), agentHome: join(dir, "home"), ...(maxTurns === undefined ? {} : { maxTurns }) });

test("reconfigure moves a running Main Session to the new model and thinking level", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    await withPivot({ main: mainThatAnswersInText(), builtin: builtinIn(dir), messengerless: true }, async ({ pivot, probe }) => {
      assert.deepEqual(await probe.mainSettings(), { model: "faux-main/main-1", thinkingLevel: "medium" });
      await pivot.reconfigure({ mainModel: { provider: "faux-main", modelId: "main-2" }, thinkingLevel: "high" });
      assert.deepEqual(await probe.mainSettings(), { model: "faux-main/main-2", thinkingLevel: "high" });
    });
  });
});

test("a reopened Main Session follows the settings of the open, not the ones it was created with", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const path = join(dir, "pivot.sqlite");
    const run = async (mainModel: { provider: string; modelId: string }) =>
      withPivot({ main: mainThatAnswersInText(), storage: await openNodeSqliteStorage(path), builtin: builtinIn(dir), messengerless: true, mainModel }, ({ probe }) => probe.mainSettings());
    assert.equal((await run({ provider: "faux-main", modelId: "main-1" })).model, "faux-main/main-1");
    assert.equal((await run({ provider: "faux-main", modelId: "main-2" })).model, "faux-main/main-2");
  });
});

test("reconfigure reaches the next Ticket: executor model and the built-in turn limit, not the one already running", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const builtin = builtinIn(dir, 10);
    await withPivot({ main: mainThatAnswersInText(), builtin, env: workDirEnv, messengerless: true }, async ({ core, pivot, probe }) => {
      await core.receive(consoleTrigger("m1", "first job"));
      await probe.mainIdle();
      const first = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
      assert.deepEqual(await probe.executorSettings(first), { model: "faux-exec/exec-1", maxTurns: 10 });
      await pivot.reconfigure({ executorModel: { provider: "faux-exec", modelId: "exec-2" }, maxTurns: 25 });
      await core.receive(consoleTrigger("m2", "second job"));
      await probe.mainIdle();
      const second = ticketIdOf(CONSOLE_SOURCE, "m2", 0);
      assert.deepEqual(await probe.executorSettings(second), { model: "faux-exec/exec-2", maxTurns: 25 });
      assert.deepEqual(await probe.executorSettings(first), { model: "faux-exec/exec-1", maxTurns: 10 });
    });
  });
});

test("reconfigure refuses a turn limit that is not an integer of 1 or more, and changes nothing", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    await withPivot({ main: mainThatAnswersInText(), builtin: builtinIn(dir), messengerless: true }, async ({ pivot, probe }) => {
      await assert.rejects(() => pivot.reconfigure({ maxTurns: 0, thinkingLevel: "high" }), RangeError);
      assert.equal((await probe.mainSettings()).thinkingLevel, "medium");
    });
  });
});
