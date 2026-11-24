import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFakePaneDriver, createMemoryClaimStore } from "@pivot/extension-api/testing";
import type { ExecutorContext } from "@pivot/extension-api";
import { mayStart } from "../src/executor-sessions.ts";
import { ticketIdOf } from "../src/ids.ts";
import { recordProgress } from "../src/progress-latch.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, say, scripted, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

async function until(holds: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

test("mayStart is a count: under the limit starts, at it refuses, no limit never refuses", () => {
  assert.equal(mayStart(0, 1), true);
  assert.equal(mayStart(0, 4), true, "an empty Executor starts");
  assert.equal(mayStart(1, 1), false, "at the limit, nothing new starts");
  assert.equal(mayStart(9, 4), false);
  assert.equal(mayStart(1_000, Number.POSITIVE_INFINITY), true, "no limit never refuses");
});

test("the progress latch moves forward and never back, so a repeated progress changes nothing", () => {
  assert.equal(recordProgress({}, 5), 5);
  assert.equal(recordProgress({ lastProgressAt: 5 }, 9), 9);
  assert.equal(recordProgress({ lastProgressAt: 9 }, 5), 9, "an earlier accepted progress does not move the latch back");
  assert.equal(recordProgress({ lastProgressAt: 9 }, 9), 9);
});

test("an accepted progress Report moves the Ticket's progress latch", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-progress-"));
  try {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const exec = scripted((_last, index) => {
      if (index === 0) return call("report", { state: "progress", text: "checking the build" });
      return say("finished");
    });
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, messengerless: true, now: () => 1_000 }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "check the build"));
      await until(async () => (await core.read({ kind: "ticket", ticketId })) !== undefined, "the Ticket");
      await until(async () => (await probe.lastProgressAt(ticketId)) !== undefined, "the progress latch");
      assert.equal(await probe.lastProgressAt(ticketId), 1_000, "the accepted progress set the latch to the clock it was accepted at");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// P7's count limit, refused as a `failed` Report: with one session free, the second Ticket is told why instead of
// waiting silently or starting a session that does not exist.
test("a Ticket past the Executor's maxSessions gets a failed Report instead of starting", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-limit-"));
  try {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home"), maxSessions: 1 };
    // The first Ticket keeps working: a progress Report ends no period, so it stays open and the session stays taken.
    const exec = scripted(() => call("report", { state: "progress", text: "still working" }));
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "first piece of work"));
      await core.receive(consoleTrigger("m2", "second piece of work"));
      const said = async (): Promise<string> => (await probe.mainMessages()).map((message) => message.text).join("\n");
      await until(async () => /already runs its limit of 1 Tickets/.test(await said()), "the refusal");
      assert.match(await said(), /already runs its limit of 1 Tickets/, "the refusal reached the person");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pane the dead generation left alive is killed by reconcile on open, and an open Ticket's pane is left alone", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-reconcile-"));
  try {
    const driver = createFakePaneDriver({ name: "pane", maxSessions: 8 });
    // A pane for a Ticket that no longer exists, left behind by a generation killed before `stop`.
    const goneContext: ExecutorContext = {
      core: { progress: async () => "relayed", report: async () => {} },
      workDir: join(dir, "work", "gone-ticket"),
      ticketId: "gone-ticket",
      claim: createMemoryClaimStore(),
    };
    driver.script("gone-ticket", [{ state: "progress", text: "halfway" }]);
    await driver.start({ ticketId: "gone-ticket", number: 1 } as never, goneContext);
    assert.equal(driver.isPaneAlive("gone-ticket"), true, "the pane is alive before the open");

    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const exec = scripted(() => call("report", { state: "progress", text: "still working" }));
    const config = { main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, messengerless: true, executors: { pane: driver as never }, defaultExecutor: "pane" };
    await withPivot(config, async ({ core }) => {
      await core.receive(consoleTrigger("m1", "long piece of work"));
      await until(() => driver.started.some((started) => started.ticketId !== "gone-ticket"), "the pane to start");
      const openTicket = driver.started.find((started) => started.ticketId !== "gone-ticket")!.ticketId;
      assert.equal(driver.isPaneAlive(openTicket), true, "an open Ticket's pane keeps running");
    });
    assert.deepEqual(driver.reconciledAway, ["gone-ticket"], "the dead generation's pane is gone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
