import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { observedTelemetry, say, scripted, SOURCE, whenAssigned, withPivot } from "./kit.ts";

const INTERVAL = 180_000;

test("progress shares one atomic three-minute interval across both tools, without extending the watchdog latch on refusal", async () => {
  const clock = { t: 1_000 };
  const telemetry = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), telemetry, now: () => clock.t }, async (pivot) => {
    const { core, probe, messenger } = pivot;
    const trigger = await messenger.emit({ text: "inspect", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "inspect" });
    await whenAssigned(pivot, telemetry, ticketId);
    await core.progress({ ticketId, step: "inspect", note: "Found a compatibility risk.\n\nKeep the existing path." });
    const first = await core.read({ kind: "ticket", ticketId });
    assert.equal(await probe.lastProgressAt(ticketId), clock.t);
    clock.t += 1_001;
    for (const send of [
      () => core.progress({ ticketId, step: "verify" }),
      () => core.progress({ ticketId, step: "verify", note: "Another finding" }),
      () => core.report({ ticketId, state: "progress", text: "explicit progress" }),
    ]) await assert.rejects(send, /179 seconds remain.*Keep working; do not retry/);
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.latestReport?.seq, first?.latestReport?.seq);
    assert.equal(await probe.lastProgressAt(ticketId), 1_000, "refusal cannot manufacture progress or a stall-clock reset");
    clock.t = 1_000 + INTERVAL;
    const concurrent = await Promise.allSettled([
      core.progress({ ticketId, step: "verify", note: "The old path is safe." }),
      core.report({ ticketId, state: "progress", text: "explicit progress" }),
    ]);
    assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(concurrent.filter((result) => result.status === "rejected").length, 1);
    assert.equal(await probe.lastProgressAt(ticketId), clock.t);
    clock.t += INTERVAL - 1;
    await assert.rejects(core.report({ ticketId, state: "progress", text: "too soon" }), /1 seconds remain/);
    clock.t += 1;
    assert.equal((await core.report({ ticketId, state: "progress", text: "at the boundary" })).result, "accepted");
  });
});

test("questions and every non-progress state bypass the interval and do not consume it", async () => {
  const clock = { t: 1_000 };
  const telemetry = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), telemetry, now: () => clock.t }, async (pivot) => {
    const { core, messenger } = pivot;
    for (const state of ["idle", "blocked", "ready", "failed", "dropped"] as const) {
      const trigger = await messenger.emit({ text: state, addressed: false });
      const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: state });
      await whenAssigned(pivot, telemetry, ticketId);
      await core.report({ ticketId, state: "progress", text: "initial question", question: "Which environment?" });
      assert.equal((await core.report({ ticketId, state: "progress", text: "working" })).result, "accepted", "a question does not consume the progress interval");
      assert.equal((await core.report({ ticketId, state: "progress", text: "need a decision", question: "Which branch?" })).result, "accepted");
      assert.equal((await core.report({ ticketId, state: "progress", text: "options", interview: { questions: [{ text: "Which colour?" }] } })).result, "accepted");
      assert.equal((await core.report({ ticketId, state, text: state })).result, "accepted");
    }
  });
});
