import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { call, consoleTrigger, observedTelemetry, quiesce, say, scripted, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };

// `.scratch/codemode/issues/02`: Main has no work tools, so a script there can only compose the core's own tool list. The
// switch is the Executor's, moved to Main; off must leave Main's tools exactly as they are.
test("codemode off: Main's call to codemode is refused, so the tool was never declared", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-main-codemode-off-"));
  const main = scripted((_last, index) => (index === 0 ? call("codemode", { code: "return 1;" }) : say("answered")));
  try {
    await withPivot(
      { main, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, telemetry: observedTelemetry(), messengerless: true },
      async (pivot) => {
    const { core, probe } = pivot;
    await core.receive(consoleTrigger("m1", "try it"));
    // Idle, not a fixed pause: the refusal and Main's answer after it are in the history once nothing can run.
    await quiesce(pivot);
    const messages = await probe.mainMessages();
      assert.ok(
        messages.some((message) => message.text.includes("not available")),
        `the harness refused the undeclared tool: ${JSON.stringify(messages.map((m) => m.text).slice(0, 3))}`,
      );
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("codemode on: Main's script can call a read tool, and its result comes back to the model", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-main-codemode-"));
  try {
    const main = scripted((last, index) => {
      if (index === 0) return call("codemode", { code: "const r = await tools.read_tickets({}); return r;" });
      if (last.role === "toolResult") return say(`script returned ${last.text.slice(0, 60)}`);
      return say("answered");
    });
    const telemetry = observedTelemetry();
    await withPivot(
      { main, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, env: workDirEnv, telemetry, messengerless: true, codingTools: [{ tool: "codemode", scope: "main" }] },
      async (pivot) => {
        const { core, probe } = pivot;
        await core.receive(consoleTrigger("m1", "list the tickets"));
        // A fixed 1.2 s pause failed under load with the tool result not yet in the history (#298, related section).
        await quiesce(pivot);
        const messages = await probe.mainMessages();
        assert.ok(!messages.some((message) => message.text.includes("not available")), "the codemode tool was declared and the call reached it");
        assert.ok(
          messages.some((message) => message.text.includes("script returned")),
          `the script's own result came back: ${JSON.stringify(messages.map((m) => m.text).slice(0, 4))}`,
        );
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
