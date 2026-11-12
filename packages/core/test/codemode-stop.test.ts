import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ticketIdOf } from "../src/ids.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, scripted, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 90_000 };

const waitFor = async (check: () => boolean, what: string, ms = 20_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
};

// `.scratch/codemode/issues/01` acceptance 3: `stop` while a script runs stops the script and the Ticket, and a stopped
// Ticket does not resume. The script writes a marker through a nested bash, sleeps, and would write a second file after
// the sleep; a stop that really ends the script leaves the second file absent.
test("stop while a codemode script runs: the Ticket is Stopped, the lane is sealed, and the rest of the script never runs", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-codemode-stop-"));
  try {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const workDir = join(builtin.workRoot, ticketId);
    const script = [
      "await tools.bash({ command: 'echo started > started.txt' });",
      "await tools.bash({ command: 'sleep 3; echo late > late.txt' });",
      "return 'the script ran to its end';",
    ].join("\n");
    const main = mainThatAnswersInText();
    const exec = scripted((_last, index) => (index === 0 ? call("codemode", { code: script }) : say("finished")));
    const telemetry = observedTelemetry();
    await withPivot({ main, exec, builtin, codingTools: [{ tool: "codemode" }, { tool: "read" }], env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "run a long script"));
      await waitFor(() => existsSync(join(workDir, "started.txt")), "the script's first nested call");
      assert.deepEqual(await core.stop({ ticketId }), { result: "stopped", ticketId });
      const view = await core.read({ kind: "ticket", ticketId });
      assert.equal(view?.stage, "stopped");
      assert.equal(await probe.sealed(ticketId), true, "the Executor conversation is sealed");
      assert.deepEqual(await core.stop({ ticketId }), { result: "already_stopped", ticketId });
      assert.deepEqual(await core.read({ kind: "open-tickets" }), [], "no open Ticket remains");

      // Longer than the script's sleep: a stopped script writes nothing more.
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      assert.equal(existsSync(join(workDir, "late.txt")), false, "the rest of the script did not run after the stop");
      assert.equal(exec.calls.length, 1, "no model call after the stop");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
