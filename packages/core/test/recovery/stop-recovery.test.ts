import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { FAILPOINTS, type FailpointName } from "../../src/index.ts";
import { viewOf } from "../attention-kit.ts";
import { FAULT_APOLOGY, postedTexts } from "../follow-kit.ts";
import { quiesce } from "../kit.ts";
import { assertMainNoDuplicates, assertRecovered, crashAndReopen, crashAt, fell, shield, TEST_OPTIONS } from "../recovery-kit.ts";
import { mainForStops, replyTextFor } from "../stop-main-kit.ts";
import {
  assertExactPosts,
  assertPeriods,
  assertQuietStopReopen,
  FAILURE_TEXT,
  gatedExec,
  openTicket,
  periodIs,
  playCrash,
  resumedTicket,
  RESULT1,
  RETRY_RESULT,
  startStopPivot,
  stopExecutor,
  type StopRecovered,
  type StopWorld,
} from "../stop-kit.ts";
import { observedTelemetry, withTimeout } from "../kit.ts";
import { post } from "../follow-kit.ts";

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

// Checks derived from the e2e twin (stop/assertions.ts's `assertStop`/`assertRetry`, which read the same shape from a
// real process): exact posts per thread (its `count(where, ...)` lines plus `assertSettled`'s "posted only inside
// threads"), the full period shape (`follow.periods[ticketId]?.map((p) => [p.reason, p.hasPrev, p.status])`), and
// Main dedupe (`assertSettled`'s "a Trigger reached Main twice in one conversation"). Core calls `core.stop`/`core.retry`
// directly, so, unlike e2e's Main-tool-call stop, no confirmation text is posted here outside the stop_ticket variant.
//
// `strayOk`: `resumedTicket`'s follow-up (`resume()` posts the message through the ordinary addressed-message path,
// then calls `core.deliver` directly) also reaches Main, whose script answers a message matching no
// FOLLOW:/LINK:/ASK/NEW:/QUICK: prefix with reply "ok". That reply races the crash's own arm time, so whether it lands
// depends on how many cooperative turns run before the injected crash arms the storage at each point: it was present at
// stop.after-intent-commit, stop.after-conversation-abort and stop.after-task-abort and absent at stop.before-commit on
// 8caa427, and adding a Durable hook to Main's runs (the loop stop's settle hook) moved it at stop.after-intent-commit.
// So with `strayOk` the start thread holds the result, and "ok" after it only if it landed, once, at the first read; nothing
// else. Once recovered Main is idle and nothing is pending it must hold "ok" exactly once, whichever side of the race it fell.
const STOP_POSTS = (resumed: boolean, strayLanded: boolean) => (resumed ? ["result one", ...(strayLanded ? ["ok"] : [])] : []);
const STOP_PERIODS = (resumed: boolean): readonly (readonly [string, boolean, string])[] =>
  resumed ? [["start", false, "completed"], ["resume", true, "stopped"]] : [["start", false, "stopped"]];

async function checkStopStory(recovered: StopRecovered, resumed: boolean, strayOk = false): Promise<void> {
  const strayLanded = strayOk && postedTexts(recovered.pivot, recovered.startThread).includes("ok");
  assertExactPosts(recovered, recovered.startThread, STOP_POSTS(resumed, strayLanded));
  await assertPeriods(recovered, recovered.ticketId, STOP_PERIODS(resumed));
  assertMainNoDuplicates(recovered.main);
  if (strayOk && resumed) {
    await withTimeout(recovered.pivot.probe.mainIdle(), "recovered Main to answer the follow-up");
    await quiesce(recovered.pivot, recovered.messenger);
    assertExactPosts(recovered, recovered.startThread, STOP_POSTS(resumed, true));
  }
}

for (const variant of ["open", "resume"] as const) {
  test(`QX1 (${variant}): crash before the stop's commit: the replayed stop stops the Ticket once`, TEST_OPTIONS, async () => {
    const crashed = await playCrash({ point: "stop.before-commit", hit: 1, variant, verb: "stop" });
    let recovered = await crashed.reopen();
    try {
      const { ticketId } = recovered;
      if (variant === "open") assert.equal((await viewOf(recovered.pivot, ticketId)).stage, "open", "nothing was decided before the crash");
      assert.deepEqual(await recovered.pivot.core.stop({ ticketId }), { result: "stopped", ticketId });
      await stoppedAndSealed(recovered);
      assert.equal(recovered.executor.stops.length - recovered.stopsBeforeCrash, 1);
      assert.deepEqual(await recovered.pivot.core.stop({ ticketId }), { result: "already_stopped", ticketId });
      assert.equal(recovered.executor.stops.length - recovered.stopsBeforeCrash, 1);

      await checkStopStory(recovered, variant === "resume");
      recovered = await assertQuietStopReopen(recovered);
    } finally {
      crashed.release();
      await recovered.pivot.stop();
    }
  });
}

for (const variant of ["open", "resume"] as const) {
  for (const point of ["stop.after-intent-commit", "stop.after-conversation-abort"] as const) {
    test(`QX2/QX3: crash at ${point}#1 on ${variant === "open" ? "an open" : "a Resume"} period: Recovery finishes the stop and starts nothing`, TEST_OPTIONS, async () => {
      const crashed = await playCrash({ point, hit: 1, variant, verb: "stop" });
      let recovered = await crashed.reopen();
      try {
        await stoppedAndSealed(recovered);
        nothingNewStarted(recovered);
        assert.ok(recovered.executor.stops.length > recovered.stopsBeforeCrash, "extension.stop was called in the new process");
        assert.deepEqual(await recovered.pivot.core.read({ kind: "open-tickets" }), []);

        await checkStopStory(recovered, variant === "resume", variant === "resume");
        recovered = await assertQuietStopReopen(recovered);
      } finally {
        crashed.release();
        await recovered.pivot.stop();
      }
    });
  }
}

for (const variant of ["open", "resume"] as const) {
  test(`QX4 (${variant}): crash after the task abort: the Ticket ends Stopped and sealed and nothing is started (A3)`, TEST_OPTIONS, async () => {
    const crashed = await playCrash({ point: "stop.after-task-abort", hit: 1, variant, verb: "stop" });
    let recovered = await crashed.reopen();
    try {
      await stoppedAndSealed(recovered);
      nothingNewStarted(recovered);

      await checkStopStory(recovered, variant === "resume", variant === "resume");
      recovered = await assertQuietStopReopen(recovered);
    } finally {
      crashed.release();
      await recovered.pivot.stop();
    }
  });
}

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
      await assertPeriods(recovered, recovered.ticketId, STOP_PERIODS(false));
      assert.equal(recovered.executor.stops.length, stops, "a finished stop is never repeated");
    }
    await checkStopStory(recovered, false);
    recovered = await assertQuietStopReopen(recovered);
  } finally {
    crashed.release();
    await recovered.pivot.stop();
  }
});

test("QX6: the Recovery pass dies in the middle of finishing the stop: the next process finishes it", TEST_OPTIONS, async () => {
  const crashed = await playCrash({ point: "stop.after-intent-commit", hit: 1, variant: "open", verb: "stop" });
  const second = crashAt("stop.after-conversation-abort", 1);
  await assert.rejects(crashed.reopen(second));
  let recovered = await crashed.reopen();
  try {
    await stoppedAndSealed(recovered);
    nothingNewStarted(recovered);

    await checkStopStory(recovered, false);
    recovered = await assertQuietStopReopen(recovered);
  } finally {
    crashed.release();
    await recovered.pivot.stop();
  }
});

for (const point of ["retry.before-commit", "retry.after-commit", "retry.after-handoff"] as const) {
  test(`QX7: crash at ${point}#1 of a retry in an open period: one retry Assignment, the replayed call returns its number, one RESULT`, TEST_OPTIONS, async () => {
    const crashed = await playCrash({ point, hit: 1, variant: "failed", verb: "retry" });
    let recovered = await crashed.reopen();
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

      // (4) Assignment 2's extension.start ran in the recovery open (a per-open fact, not just "somewhere across the run"),
      // and no third Assignment number ever appeared: the at-least-once re-invocation of a crashed retry is the same
      // number, not a new one.
      const inRecoveryOpen = executor.starts.slice(recovered.startsBeforeCrash);
      assert.ok(inRecoveryOpen.some((assignment) => assignment.number === 2), "Assignment 2's extension.start ran in the recovery open");
      assert.deepEqual([...new Set(executor.starts.map((assignment) => assignment.number))], [1, 2], "no Assignment number beyond 1 and 2 appeared");

      // KR3 (e2e `retryStartedIn: "both"`): at retry.after-handoff, startRetry (the handoff) already ran before the
      // process died, so the pre-crash side of the same property holds too: Assignment 2's extension.start ran
      // exactly once in the crashed process, not only in the recovery open. At the two earlier points
      // (before-commit, after-commit) the handoff has not happened yet, so nothing is asserted there.
      if (point === "retry.after-handoff") {
        const beforeCrash = executor.starts.slice(0, recovered.startsBeforeCrash);
        assert.equal(beforeCrash.filter((assignment) => assignment.number === 2).length, 1, "Assignment 2's extension.start ran once before the kill");
      }
      // e2e's `lastCall.users === 2`: the Executor conversation holds the brief and the retry text once each, not
      // the retry text twice (a replayed handoff re-submitting under the same key would not grow this).
      assert.equal(new Set(exec.requests.at(-1)).size, 2, "the conversation holds the brief and the retry once");

      assertExactPosts(recovered, startThread, [FAILURE_TEXT, RETRY_RESULT]);
      await assertPeriods(recovered, ticketId, [["start", false, "completed"]]);
      assertMainNoDuplicates(recovered.main);
      recovered = await assertQuietStopReopen(recovered);
    } finally {
      crashed.release();
      await recovered.pivot.stop();
    }
  });
}

test("QX8: crash after the commit of a retry of a faulted period: the new period starts one retry Assignment", TEST_OPTIONS, async () => {
  const crashed = await playCrash({ point: "retry.after-commit", hit: 1, variant: "faulted", verb: "retry" });
  let recovered = await crashed.reopen();
  try {
    const { ticketId, executor } = recovered;
    const started = await executor.whenAssignment((assignment) => assignment.reason === "retry");
    assert.equal(started.number, 2);
    await periodIs(recovered, ticketId, "completed");
    assert.equal(executor.starts.filter((assignment) => assignment.reason === "retry").length, 1);
    await assertPeriods(recovered, ticketId, [
      ["start", false, "faulted"],
      ["retry", true, "completed"],
    ]);

    // `faultedTicket` creates its Ticket through Main's create_ticket tool with the Trigger's own text as the brief
    // ("NEW: write hello.txt"), unlike `openTicket`'s fixed brief "work". Its Report commits (and Main relays the
    // ready result) before the seal that `settle.before-seal` crashes at, so the first RESULT posts once per kill
    // cycle before the restart limit gives up and the apology follows; the retried Assignment's own result is last.
    assertExactPosts(recovered, recovered.startThread, ["result one", FAULT_APOLOGY, "result one"]);
    assertMainNoDuplicates(recovered.main);
    recovered = await assertQuietStopReopen(recovered);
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

// (6) A stop that comes through Main's stop_ticket tool call (TS5's shape), not a direct `core.stop`, crashed right
// after the intent commit: the tool call's result never reached Main before the crash, so Recovery finishing the stop
// must still leave exactly one reply posted, never a replayed second one. KS2's resume variant (e2e: stop-resumed,
// stop.after-intent-commit#1, through Main's stop_ticket, one confirmation) is the same shape on a Resume period:
// `findTicketIn` must read the newest period, not the first one, or the intent commit would see the wrong period.
for (const variant of ["open", "resume"] as const) {
  test(`QX10 (${variant}): a stop through Main's stop_ticket tool call, crashed at the intent commit: Recovery finishes it and Main replies once`, TEST_OPTIONS, async () => {
    const crash = crashAt("stop.after-intent-commit", 1);
    const main = mainForStops();
    const exec = gatedExec({ from: { index: variant === "resume" ? 2 : 0, until: new Promise<void>(() => {}) } });
    const executor = stopExecutor();
    const base = new MemoryStorage();
    const platform = createFakeMessenger();
    const telemetry = observedTelemetry();
    const first = await startStopPivot({ main, exec, executor: executor.extension, messenger: platform, storage: crash.wrap(base), testHooks: crash.hooks, telemetry });
    const world: StopWorld = { pivot: first, main, exec, executor, telemetry };
    const { ticketId, startThread } = variant === "resume" ? await resumedTicket(world) : await openTicket(world);
    void post(first, startThread, `STOP:${ticketId}`).catch(() => undefined);
    await fell(first, crash);

    let platformNow = platform;
    const open = async (): Promise<StopRecovered> => {
      platformNow = platformNow.restart();
      const openTelemetry = observedTelemetry();
      const pivot = await startStopPivot({ main, exec, executor: executor.extension, messenger: platformNow, storage: shield(base), telemetry: openTelemetry });
      const recovered: StopRecovered = {
        storage: base,
        main,
        exec,
        executor,
        ticketId,
        startThread,
        callsBeforeCrash: exec.calls.length,
        startsBeforeCrash: executor.starts.length,
        stopsBeforeCrash: executor.stops.length,
        deliveriesBeforeCrash: executor.deliveries.length,
        release: () => undefined,
        pivot,
        messenger: platformNow,
        telemetry: openTelemetry,
        reopen: open,
      };
      return recovered;
    };
    let recovered = await open();
    try {
      const { pivot, telemetry: telemetry2, messenger: next } = recovered;
      await telemetry2.waitFor(async () => (await pivot.probe.periods(ticketId)).at(-1)?.status === "stopped", "the Ticket to stop");
      await telemetry2.waitFor(async () => main.results.some((result) => result.tool === "stop_ticket"), "Main's stop_ticket result");
      await withTimeout(pivot.probe.mainIdle(), "Main to post its reply");
      await quiesce(pivot, next);

      // `resumedTicket`'s follow-up reaches mainForStops too, whose `decide()` only recognizes `STOP:`: the
      // same stray "ok" reply `checkStopStory` documents for mainForFollowUps.
      const posts = variant === "resume" ? [RESULT1, "ok", replyTextFor("stop_ticket", ticketId)] : [replyTextFor("stop_ticket", ticketId)];
      const periods: readonly (readonly [string, boolean, string])[] =
        variant === "resume" ? [["start", false, "completed"], ["resume", true, "stopped"]] : [["start", false, "stopped"]];
      assertExactPosts({ pivot, messenger: next }, startThread, posts);
      await assertPeriods({ pivot }, ticketId, periods);
      assertMainNoDuplicates(main);
      assert.equal(main.results.filter((result) => result.tool === "stop_ticket").length, 1, "Main's stop_ticket call ran once");

      recovered = await assertQuietStopReopen(recovered);
    } finally {
      await recovered.pivot.stop();
    }
  });
}
