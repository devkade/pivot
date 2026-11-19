import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { CONTINUE_TEXT } from "../src/builtin-self-check.ts";
import { ticketIdOf } from "../src/ids.ts";
import { call, observedTelemetry, quiesce, scripted, SOURCE, startPivot, withTimeout, type Started } from "./kit.ts";
import { crashAt, fell, shield, TEST_OPTIONS, ticketTerminal } from "./recovery-kit.ts";

// The turn-cap hang (ticket 4d1a98966bb7e16e, analysis of ticket 4d1a98966bb7e16e). A run that reported *progress* and was
// then cut off at `maxTurns` counted as reported, so the self-check returned, no nudge and no `failed` Report followed,
// and the Ticket sat in `settle` with no run left and no way back: a restart re-walked the same settled `assign:1`, whose
// `reported` was still true. These tests run a real Durable harness with the built-in Executor and a real turn cap.
//
// The Executor script: the first turn of every run sends a `progress` Report (a hand-sent one, no heartbeat mark — the
// shape that used to count), then every later turn calls a tool, so the run keeps taking turns until the cap cuts it off.

const maxTurns = 2;

function capThenReport(brief: string) {
  return scripted((last) => {
    if (last.text.includes(CONTINUE_TEXT)) return call("report", { state: "ready", text: `${brief} done`, evidence: "node --test ok" });
    if (last.role === "toolResult") return call("report", { state: "progress", text: "still working" });
    return call("report", { state: "progress", text: "halfway" });
  });
}

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "pivot-turn-cap-"));
  return { dir, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home"), maxTurns } };
}

// A `failed` Report does not end a Ticket (it leaves it open and retryable), so this waits for the Report, not the task.
async function failedReportOf(pivot: Started, ticketId: string) {
  return withTimeout(
    (async () => {
      for (;;) {
        const view = await pivot.core.read({ kind: "ticket", ticketId });
        if (view?.latestReport?.state === "failed") return view.latestReport;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })(),
    "the Ticket to take a failed Report",
    20_000,
  );
}

test("a run cut off at the turn limit after a progress Report is continued and the Ticket finishes", TEST_OPTIONS, async () => {
  const { dir, builtin } = workspace();
  try {
    const exec = capThenReport("work");
    const messenger = createFakeMessenger();
    const telemetry = observedTelemetry();
    const base = new MemoryStorage();
    const pivot = await startPivot({ main: scripted(() => call("reply", { text: "ok" })), exec, builtin, messenger, storage: base, telemetry });
    try {
      const trigger = await messenger.emit({ text: "quiet", addressed: false });
      const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
      await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "long work" });
      await telemetry.waitFor(() => ticketTerminal(base), "the Ticket to end");
      const view = await pivot.core.read({ kind: "ticket", ticketId });
      assert.equal(view?.stage, "completed", "the continued run reported ready, so the Ticket ends");
      // The run the cap cut off was continued, and the continuation is what finished the work.
      assert.ok(
        exec.calls.some((seen) => seen.text.includes(CONTINUE_TEXT)),
        `the Executor was told to continue; it saw ${JSON.stringify(exec.calls.map((seen) => seen.text.slice(0, 40)))}`,
      );
      await quiesce(pivot, messenger);
    } finally {
      await pivot.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Ticket whose every run is cut off ends with a failed Report naming the reason, not a silent hang", TEST_OPTIONS, async () => {
  const { dir, builtin } = workspace();
  try {
    // Every run reports progress and is then cut off: the shape that used to leave the Ticket in `settle` for ever.
    const exec = scripted((last) =>
      last.role === "toolResult" ? call("report", { state: "progress", text: "still working" }) : call("report", { state: "progress", text: "halfway" }),
    );
    const messenger = createFakeMessenger();
    const base = new MemoryStorage();
    const pivot = await startPivot({ main: scripted(() => call("reply", { text: "ok" })), exec, builtin, messenger, storage: base });
    try {
      const trigger = await messenger.emit({ text: "quiet", addressed: false });
      const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
      await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "never finishing" });
      const failed = await failedReportOf(pivot, ticketId);
      assert.match(failed.text, /turn_limit/, "the failed Report names the reason");
      assert.match(failed.text, /cut off/);
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.stage, "open", "a failed Report leaves the Ticket open for a retry");
    } finally {
      await pivot.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The recovery hole the analysis found (§1.5): a restart re-walked `assign:1`, whose submission was already settled, so a
// capped run was "reported" and nothing ever started again. This crashes the process at the moment the continue is
// submitted, then reopens over the same storage: Recovery starts the Assignment again and the Ticket finishes.
test("a restart after a capped run revives the Ticket instead of leaving it in settle", TEST_OPTIONS, async () => {
  const { dir, builtin } = workspace();
  try {
    const main = scripted(() => call("reply", { text: "ok" }));
    const messenger = createFakeMessenger();
    const base = new MemoryStorage();
    const crash = crashAt("exec.after-submit", 2);
    const first = await startPivot({ main, exec: capThenReport("work"), builtin, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "long work" });
    await fell(first, crash);
    assert.equal(await ticketTerminal(base), false, "the crashed process left the Ticket open, mid-work");

    const exec = capThenReport("work");
    const telemetry = observedTelemetry();
    const second = await startPivot({ main, exec, builtin, messenger: messenger.restart(), storage: shield(base), telemetry });
    try {
      await telemetry.waitFor(() => ticketTerminal(base), "the revived Ticket to end");
      assert.equal((await second.core.read({ kind: "ticket", ticketId }))?.stage, "completed");
      assert.ok(
        exec.calls.some((seen) => seen.text.includes(CONTINUE_TEXT)),
        `the reopened process continued the capped run; it saw ${JSON.stringify(exec.calls.map((seen) => seen.text.slice(0, 40)))}`,
      );
      assert.ok(exec.calls.length >= 2, `the reopened process ran the continue and its tools, ${exec.calls.length} call(s)`);
    } finally {
      await second.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
