import assert from "node:assert/strict";
import { test } from "node:test";
import { FAILPOINTS, type FailpointName } from "../../src/index.ts";
import { viewOf } from "../attention-kit.ts";
import { postedTexts } from "../follow-kit.ts";
import { assertRecovered, crashAndReopen, crashAt, TEST_OPTIONS } from "../recovery-kit.ts";
import { periodIs, playCrash, RETRY_RESULT, type StopRecovered } from "../stop-kit.ts";

const stoppedAndSealed = async (recovered: StopRecovered) => {
  await periodIs(recovered, recovered.ticketId, "stopped");
  assert.equal(await recovered.pivot.probe.sealed(recovered.ticketId), true, "the lane is sealed");
  assert.equal((await viewOf(recovered.pivot, recovered.ticketId)).status, "stopped");
};

const nothingNewStarted = (recovered: StopRecovered) => {
  assert.equal(recovered.executor.starts.length, recovered.startsBeforeCrash, "no extension.start in the new process");
  assert.equal(recovered.executor.deliveries.length, recovered.deliveriesBeforeCrash, "no extension.deliver in the new process");
  assert.equal(recovered.exec.calls.length, recovered.callsBeforeCrash, "no model call in the new process");
};

test("QX1: crash before the stop's commit: the replayed stop stops the Ticket once", TEST_OPTIONS, async () => {
  const crashed = await playCrash({ point: "stop.before-commit", hit: 1, variant: "open", verb: "stop" });
  const recovered = await crashed.reopen();
  try {
    const { ticketId } = recovered;
    assert.equal((await viewOf(recovered.pivot, ticketId)).stage, "open", "nothing was decided before the crash");
    assert.deepEqual(await recovered.pivot.core.stop({ ticketId }), { result: "stopped", ticketId });
    await stoppedAndSealed(recovered);
    assert.equal(recovered.executor.stops.length - recovered.stopsBeforeCrash, 1);
    assert.deepEqual(await recovered.pivot.core.stop({ ticketId }), { result: "already_stopped", ticketId });
    assert.equal(recovered.executor.stops.length - recovered.stopsBeforeCrash, 1);
  } finally {
    crashed.release();
    await recovered.pivot.stop();
  }
});

for (const variant of ["open", "resume"] as const) {
  for (const point of ["stop.after-intent-commit", "stop.after-conversation-abort"] as const) {
    test(`QX2/QX3: crash at ${point}#1 on ${variant === "open" ? "an open" : "a Resume"} period: Recovery finishes the stop and starts nothing`, TEST_OPTIONS, async () => {
      const crashed = await playCrash({ point, hit: 1, variant, verb: "stop" });
      const recovered = await crashed.reopen();
      try {
        await stoppedAndSealed(recovered);
        nothingNewStarted(recovered);
        assert.ok(recovered.executor.stops.length > recovered.stopsBeforeCrash, "extension.stop was called in the new process");
        assert.deepEqual(await recovered.pivot.core.read({ kind: "open-tickets" }), []);
      } finally {
        crashed.release();
        await recovered.pivot.stop();
      }
    });
  }
}

test("QX4: crash after the task abort: the Ticket ends Stopped and sealed and nothing is started (A3)", TEST_OPTIONS, async () => {
  const crashed = await playCrash({ point: "stop.after-task-abort", hit: 1, variant: "open", verb: "stop" });
  const recovered = await crashed.reopen();
  try {
    await stoppedAndSealed(recovered);
    nothingNewStarted(recovered);
  } finally {
    crashed.release();
    await recovered.pivot.stop();
  }
});

test("QX5: reopening twice after a finished stop changes nothing", TEST_OPTIONS, async () => {
  const crashed = await playCrash({ point: "stop.after-task-abort", hit: 1, variant: "open", verb: "stop" });
  let recovered = await crashed.reopen();
  try {
    await stoppedAndSealed(recovered);
    const stops = recovered.executor.stops.length;
    for (let round = 0; round < 2; round += 1) {
      await recovered.pivot.stop();
      recovered = await recovered.reopen();
      await stoppedAndSealed(recovered);
      nothingNewStarted(recovered);
      assert.deepEqual(await recovered.pivot.core.read({ kind: "open-tickets" }), []);
      assert.deepEqual((await recovered.pivot.probe.periods(recovered.ticketId)).map((period) => period.status), ["stopped"]);
      assert.equal(recovered.executor.stops.length, stops, "a finished stop is never repeated");
    }
  } finally {
    crashed.release();
    await recovered.pivot.stop();
  }
});

test("QX6: the Recovery pass dies in the middle of finishing the stop: the next process finishes it", TEST_OPTIONS, async () => {
  const crashed = await playCrash({ point: "stop.after-intent-commit", hit: 1, variant: "open", verb: "stop" });
  const second = crashAt("stop.after-conversation-abort", 1);
  await assert.rejects(crashed.reopen(second));
  const recovered = await crashed.reopen();
  try {
    await stoppedAndSealed(recovered);
    nothingNewStarted(recovered);
  } finally {
    crashed.release();
    await recovered.pivot.stop();
  }
});

for (const point of ["retry.before-commit", "retry.after-commit", "retry.after-handoff"] as const) {
  test(`QX7: crash at ${point}#1 of a retry in an open period: one retry Assignment, the replayed call returns its number, one RESULT`, TEST_OPTIONS, async () => {
    const crashed = await playCrash({ point, hit: 1, variant: "failed", verb: "retry" });
    const recovered = await crashed.reopen();
    try {
      const { ticketId, startThread, executor, exec } = recovered;
      assert.deepEqual(await recovered.pivot.core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
      crashed.release();
      await periodIs(recovered, ticketId, "completed");
      assert.equal((await viewOf(recovered.pivot, ticketId)).outcome?.text, RETRY_RESULT);

      const retries = executor.starts.filter((assignment) => assignment.reason === "retry");
      assert.deepEqual([...new Set(retries.map((assignment) => assignment.number))], [2], "one retry Assignment number across processes");
      const brief = retries[0]!.brief;
      assert.equal(exec.requests.at(-1)!.filter((text) => text === brief).length, 1, "the retry brief reached the Executor once");
      await recovered.telemetry.waitFor(async () => postedTexts(recovered.pivot, startThread).filter((text) => text === RETRY_RESULT).length === 1, "the RESULT to be posted");
      await recovered.pivot.probe.mainIdle();
      assert.equal(postedTexts(recovered.pivot, startThread).filter((text) => text === RETRY_RESULT).length, 1);
    } finally {
      crashed.release();
      await recovered.pivot.stop();
    }
  });
}

test("QX8: crash after the commit of a retry of a faulted period: the new period starts one retry Assignment", TEST_OPTIONS, async () => {
  const crashed = await playCrash({ point: "retry.after-commit", hit: 1, variant: "faulted", verb: "retry" });
  const recovered = await crashed.reopen();
  try {
    const { ticketId, executor } = recovered;
    const started = await executor.whenAssignment((assignment) => assignment.reason === "retry");
    assert.equal(started.number, 2);
    await periodIs(recovered, ticketId, "completed");
    assert.equal(executor.starts.filter((assignment) => assignment.reason === "retry").length, 1);
    assert.deepEqual((await recovered.pivot.probe.periods(ticketId)).map((period) => [period.reason, period.status]), [
      ["start", "faulted"],
      ["retry", "completed"],
    ]);
  } finally {
    crashed.release();
    await recovered.pivot.stop();
  }
});

test("QX9: the seven new failpoints are listed after the attention point and survive the S1a story through the kit's special case", TEST_OPTIONS, async () => {
  const names: FailpointName[] = [
    "stop.before-commit",
    "stop.after-intent-commit",
    "stop.after-conversation-abort",
    "stop.after-task-abort",
    "retry.before-commit",
    "retry.after-commit",
    "retry.after-handoff",
  ];
  const at = FAILPOINTS.indexOf("report.after-attention-commit");
  assert.deepEqual(FAILPOINTS.slice(at + 1, at + 1 + names.length), names);
  for (const name of names) {
    const recovered = await crashAndReopen(name);
    try {
      await assertRecovered(recovered);
    } finally {
      await recovered.pivot.stop();
    }
  }
});
