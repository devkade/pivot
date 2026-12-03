import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { threadKey } from "@pivot/extension-api";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import type { FailpointName } from "../../src/index.ts";
import { ticketIdOf } from "../../src/ids.ts";
import {
  ACK,
  assertFollowDeliveries,
  assertFollowPosts,
  assertStartsOncePerOpen,
  assertUnsealedAtResume,
  countIn,
  crashFollowUp,
  execForFollowUps,
  FAULT_APOLOGY,
  followCounters,
  FOLLOW_TEXT,
  mainForFollowUps,
  OTHER_THREAD,
  post,
  postedTexts,
  reopenUntilFaulted,
  RESULT1,
  RESULT2,
  type FollowRecovered,
  type Variant,
} from "../follow-kit.ts";
import { assertMainNoDuplicates, assertQuietReopen, crashAt, fell, profileExecutor, shield, TEST_OPTIONS } from "../recovery-kit.ts";
import { ctx, observedTelemetry, quiesce, startPivot, SOURCE, subscriptionsOf } from "../kit.ts";

type Period = { reason: "start" | "resume"; hasPrev: boolean; status: string };
const START_DONE: Period = { reason: "start", hasPrev: false, status: "completed" };
const RESUME_DONE: Period = { reason: "resume", hasPrev: true, status: "completed" };

const PERIODS: Record<Variant, Period[]> = {
  live: [START_DONE],
  resume: [START_DONE, RESUME_DONE],
  attach: [START_DONE, RESUME_DONE],
  wait: [START_DONE, RESUME_DONE],
  stopped: [{ reason: "start", hasPrev: false, status: "stopped" }],
};
const NEEDLE: Record<Variant, string> = { live: FOLLOW_TEXT, resume: FOLLOW_TEXT, attach: "LINK: continue", wait: FOLLOW_TEXT, stopped: "ASK:" };

async function assertRecovered(recovered: FollowRecovered, variant: Variant): Promise<void> {
  const { pivot, telemetry, ticketId, startThread, executor, exec } = recovered;
  const expected = PERIODS[variant];
  // `attach`'s second result follows report.ts's "latest message from <thread>" line into the attached thread
  // (FR13), not the start thread every other variant uses.
  const resultThread = variant === "attach" ? OTHER_THREAD : startThread;
  const done = async (): Promise<boolean> => {
    if (JSON.stringify(await pivot.probe.periods(ticketId)) !== JSON.stringify(expected)) return false;
    if ((await pivot.probe.pendingReceipts()).length > 0) return false;
    if (variant === "stopped") return countIn(postedTexts(pivot, startThread), ACK) === 1;
    const posts = postedTexts(pivot, resultThread);
    return variant === "live" ? countIn(posts, RESULT1) + countIn(posts, RESULT2) === 1 : countIn(posts, RESULT2) === 1;
  };
  await telemetry.waitFor(done, "the follow-up story to settle after Recovery");

  const posts = postedTexts(pivot, startThread);
  const resultPosts = postedTexts(pivot, resultThread);
  // Opened through the core API: nothing was posted at creation.
  assert.equal(countIn(posts, "On it:"), 0, "no core start notice");
  if (variant === "stopped") {
    assert.equal(countIn(posts, RESULT2), 0);
    assert.equal(countIn(exec.requests.flat(), NEEDLE[variant]), 0, "the Executor never saw the message");
    assert.equal(executor.deliveries.length, 0);
    assert.equal(executor.starts.length, 1, "a stopped ticket is not started again");
  } else {
    if (variant === "live") assert.equal(countIn(posts, RESULT1) + countIn(posts, RESULT2), 1, "one result for the live period");
    else {
      assert.equal(countIn(resultPosts, RESULT2), 1, "the second result once");
      assert.equal(countIn(posts, RESULT1), 1, "the first result once");
    }
    assert.equal(countIn(exec.lastRequest(), NEEDLE[variant]), 1, "the follow-up is in the Executor conversation once");
    assert.equal(await pivot.probe.sealed(ticketId), true, "the conversation ends sealed (I11)");
  }

  const view = await pivot.core.read({ kind: "ticket", ticketId });
  if (variant !== "stopped") {
    assert.equal(view?.assignments, variant === "live" ? 1 : 2);
    assert.equal(view?.outcome?.text, variant === "live" && posts.includes(RESULT1) ? RESULT1 : RESULT2);
  }
  assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
  const tickets = await recovered.storage.scanTasks({ kind: "pivot.ticket" }, 50, undefined, ctx);
  assert.deepEqual([...new Set(tickets.items.map((task) => (task.input as unknown as { ticketId: string }).ticketId))], [ticketId], "one Ticket: the follow-up reached the existing one, never a second (e2e assertFollow)");
  assert.deepEqual(await pivot.probe.pendingReceipts(), []);
  for (const thread of [startThread, OTHER_THREAD]) {
    for (const entry of pivot.messenger.posts(threadKey(thread))) {
      assert.equal((await pivot.core.read({ kind: "receipt", messageId: entry.messageId! }))?.status, "sent", "Receipts end sent");
    }
  }
  if (variant === "attach") {
    assert.deepEqual(subscriptionsOf(await pivot.core.read({ kind: "thread", threadKey: threadKey(OTHER_THREAD) })), { threadKey: OTHER_THREAD, tickets: [ticketId] });
    assert.deepEqual(view?.threads, [startThread, OTHER_THREAD]);
  }
}

async function crashed(
  point: FailpointName,
  hit: number,
  variant: Variant,
  check?: (recovered: FollowRecovered) => void,
  recoverKills: readonly (readonly [FailpointName, number])[] = [],
): Promise<void> {
  const recovered = await crashFollowUp(point, hit, variant, recoverKills);
  let reopened: FollowRecovered | undefined;
  try {
    await assertRecovered(recovered, variant);
    check?.(recovered);
    // Wait for both sessions and the outbox to finish before checking exact posts and reopening.
    await quiesce(recovered.pivot, recovered.messenger);
    assertFollowPosts(recovered, variant);
    assertFollowDeliveries(recovered, variant);
    assertUnsealedAtResume(recovered);
    assertStartsOncePerOpen(recovered.executor.starts.slice(recovered.startsBeforeCrash));
    assertMainNoDuplicates(recovered.main);
    reopened = await assertQuietReopen(recovered, followCounters(recovered), recovered.ticketId);
  } finally {
    await (reopened ?? recovered).pivot.stop();
  }
}

test("FR1: crash before the deliver commit (live): the replayed call delivers once", TEST_OPTIONS, async () => {
  await crashed("deliver.before-commit", 1, "live", ({ executor }) => assert.equal(executor.deliveries.length, 1));
});

test("FR2: crash after the deliver commit (live): Recovery drives the ledger, one extension.deliver effect", TEST_OPTIONS, async () => {
  await crashed("deliver.after-commit", 1, "live", ({ executor }) => assert.equal(executor.deliveries.length, 1));
});

test("FR3: crash after the hand-off (live): no second submission", TEST_OPTIONS, async () => {
  await crashed("deliver.after-handoff", 1, "live", ({ executor }) => assert.ok(executor.deliveries.length >= 1));
});

test("FR4: crash before the deliver commit (resume)", TEST_OPTIONS, async () => {
  await crashed("deliver.before-commit", 1, "resume");
});

test("FR5: crash right after the wait for the settling previous period", TEST_OPTIONS, async () => {
  await crashed("deliver.after-wait", 1, "wait");
});

test("FR6: crash after the resume commit: the new task runs its start after the reopen", TEST_OPTIONS, async () => {
  await crashed("deliver.after-commit", 1, "resume", ({ executor, startsBeforeCrash }) => {
    assert.equal(startsBeforeCrash, 1, "the resumed period had not been started when the process died");
    assert.deepEqual(executor.starts.slice(startsBeforeCrash).map((assignment) => [assignment.number, assignment.reason]), [[2, "resume"]]);
  });
});

test("FR7: crash before the unseal commit: the conversation is unsealed once or not at all", TEST_OPTIONS, async () => {
  await crashed("ticket.before-start-commit", 2, "resume");
});

test("FR8: crash after the start commit: extension.start for the resume Assignment runs after the reopen", TEST_OPTIONS, async () => {
  await crashed("ticket.after-start-commit", 2, "resume", ({ executor, startsBeforeCrash }) => {
    assert.equal(startsBeforeCrash, 1);
    assert.ok(executor.starts.slice(startsBeforeCrash).some((assignment) => assignment.number === 2 && assignment.reason === "resume"));
  });
});

test("FR9: crash after submitting assign:2", TEST_OPTIONS, async () => {
  await crashed("exec.after-submit", 2, "resume");
});

test("FR10: crash after the second ready Report is recorded", TEST_OPTIONS, async () => {
  await crashed("report.after-commit", 2, "resume");
});

test("FR11: crash while the first period settles with a deliver waiting on it: the replay resumes (CP-U6)", TEST_OPTIONS, async () => {
  await crashed("settle.before-seal", 1, "wait");
});

test("FR12a: crash before the second period seals: it seals again, nothing restarts", TEST_OPTIONS, async () => {
  await crashed("settle.before-seal", 2, "resume", ({ executor }) => assert.equal(executor.starts.length, 2, "no Assignment starts for a period whose result was recorded"));
});

test("FR12b: crash after the second period sealed: nothing restarts an ended ticket", TEST_OPTIONS, async () => {
  await crashed("settle.after-seal", 2, "resume", ({ executor }) => assert.equal(executor.starts.length, 2));
});

test("FR13: crash after the deliver commit of an attaching call: the thread is subscribed once", TEST_OPTIONS, async () => {
  await crashed("deliver.after-commit", 1, "attach", ({ main }) => {
    // The relay card is what routes the result: Main answers where the person wrote last. e2e's scripted Main (KF13) follows
    // this line and posts the second result in the attached thread; this kit's Main replies in the start thread instead.
    const relays = main.calls.filter((call) => call.text.startsWith("[report ticket "));
    assert.ok((relays.at(-1)?.text ?? "").includes(`latest message from ${OTHER_THREAD}`), "the resumed period's relay names the attached thread as where the person wrote last");
  });
});

test("FR14: a stopped ticket is still refused after a crash and a reopen: no period, no Executor call (I9)", TEST_OPTIONS, async () => {
  await crashed("deliver.before-commit", 1, "stopped");
});

test("KF11: two crashes in one resume story: deliver.after-commit#1, then the recover open itself killed at ticket.after-start-commit#1", TEST_OPTIONS, async () => {
  // No core test crashed twice inside a follow/resume story before: the first kill
  // lands before the resume delivery commits, the second lands inside the recovery open, right before Assignment
  // 2's start commits. `crashed`'s shared checks (assertRecovered, assertFollowPosts, assertStartsOncePerOpen,
  // assertMainNoDuplicates, assertQuietReopen) must all still hold once the story finally reaches a clean open.
  await crashed("deliver.after-commit", 1, "resume", ({ executor, startsBeforeCrash }) => {
    assert.equal(
      executor.starts.slice(startsBeforeCrash).filter((assignment) => assignment.number === 2).length,
      1,
      "Assignment 2 started exactly once, across both kills and the final reopen",
    );
  }, [["ticket.after-start-commit", 1]]);
});

test("FR15: a period that faults after a Resume is noted once, however often the process reopens", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const main = mainForFollowUps();
  const exec = execForFollowUps();
  const executor = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  const first = createFakeMessenger();
  const crash = crashAt("settle.before-seal", 2);
  const telemetry = observedTelemetry();
  const opened = await startPivot({ main, exec, executor: executor.extension, messenger: first, storage: crash.wrap(base), testHooks: crash.hooks, restartLimit: LIMIT, telemetry });
  void first.emit({ text: "NEW: write hello.txt" }).catch(() => undefined);
  const ticketId = ticketIdOf(SOURCE, "msg-1", 0);
  await telemetry.waitFor(async () => (await opened.probe.periods(ticketId)).length === 1 && (await opened.probe.periods(ticketId))[0]!.status === "completed", "the first period to end");
  const startThread = first.openedThreads[0]!.threadKey;
  void post(opened, startThread, `FOLLOW: ${FOLLOW_TEXT}`).catch(() => undefined);
  await fell(opened, crash);

  const messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger: first, restartLimit: LIMIT, kills: 1, faults: 1 });

  for (const open of [1, 2]) {
    const again = await startPivot({ main, exec, executor: executor.extension, messenger: messenger.restart(), storage: shield(base), restartLimit: LIMIT });
    try {
      await again.probe.sweepOutbox();
      assert.deepEqual(
        (await again.probe.periods(ticketId)).map((period) => period.status),
        ["completed", "faulted"],
        `open ${open}`,
      );
      assert.equal(main.calls.filter((last) => last.text.startsWith("[fault ticket")).length, 1, "one fault note");
      assert.equal(countIn(postedTexts(again, startThread), FAULT_APOLOGY), 1, "the person was told once");
      assertMainNoDuplicates(main);
    } finally {
      await again.stop();
    }
  }
});
