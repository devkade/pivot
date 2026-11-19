import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { FAILPOINTS, type FailpointName } from "../../src/index.ts";
import { observedTelemetry, startPivot } from "../kit.ts";
import {
  assertRecovered,
  crashAndReopen,
  crashAt,
  execThatReports,
  fell,
  mainThatRelays,
  profileExecutor,
  shield,
  TEST_OPTIONS,
} from "../recovery-kit.ts";

// Every point of the closed list except two. recovery.after-assignments only exists once a pass has run (see the cascade).
// receive.after-handover-commit only fires for `receive(trigger, { deliverTo })`, which this story does not use; the
// stop-between-commit-and-hand-over case is in receive-deliver-to.test.ts.
const POINTS = FAILPOINTS.filter((name) => name !== "recovery.after-assignments" && name !== "receive.after-handover-commit");

for (const point of POINTS) {
  test("crash at " + point + "#1: Recovery leaves one Ticket, one result, sealed", TEST_OPTIONS, async () => {
    const recovered = await crashAndReopen(point, 1);
    try {
      await assertRecovered(recovered);
    } finally {
      await recovered.pivot.stop();
    }
  });
}

// The outbox points used to need a second hit to land on the result's Receipt, because the first send was the start
// notice. Creating a Ticket posts nothing now, so the result is the first send and the loop above already crashes
// inside it (outbox.after-attempt-commit#1, outbox.after-send#1, outbox.after-status-commit#1).

test("a second open changes nothing and never starts the finished Ticket again (I5)", TEST_OPTIONS, async () => {
  const recovered = await crashAndReopen("report.after-commit", 1);
  await assertRecovered(recovered);
  const started = recovered.conversations.length;
  const posts = recovered.messenger.posts(recovered.messenger.openedThreads[0]!.threadKey).length;
  await recovered.pivot.stop();

  const again = await recovered.reopen();
  try {
    await again.telemetry.waitEnded("pivot.recovery.outbox");
    assert.equal(again.conversations.length, started, "extension.start was not called for a Completed Ticket");
    assert.equal(again.messenger.posts(again.messenger.openedThreads[0]!.threadKey).length, posts, "nothing was posted again");
    await assertRecovered(again);
  } finally {
    await again.pivot.stop();
  }
});

// e2e's K-S3 (CP-S3): a crash right after the Executor's first submission commits must not regenerate the first
// user turn more than once more. `exec.calls` is cumulative across the crashed and the recovered open; a text seen
// by more than two non-toolResult calls would mean Recovery resubmitted the same brief a second extra time.
test("crash at exec.after-submit#1: the first user turn ran at most twice", TEST_OPTIONS, async () => {
  const recovered = await crashAndReopen("exec.after-submit", 1);
  try {
    await assertRecovered(recovered);
    const firstTurns = recovered.exec.calls.filter((call) => call.role !== "toolResult");
    assert.ok(firstTurns.length <= 2, `the first user turn ran ${firstTurns.length} times; at most the cut-off generation and its resumption`);
  } finally {
    await recovered.pivot.stop();
  }
});

// e2e's cascade (packages/e2e/test/recovery/cascade.kill.test.ts): four different failpoints chained across
// successive opens of the same Ticket, below the default restart limit, then one clean open finishes the story.
// On the "swapped" chain the middle pair trades places, as the e2e test does on its odd repeats.
// The order matters: the result is now the first send a story makes, so it comes after the report commit that relays
// it. A send point before that commit is never reached in a later open (measured: `outbox.after-send` between
// `exec.after-submit` and `report.after-commit` hangs on a point that never fires).
const CASCADE_CHAIN = ["create.after-commit", "exec.after-submit", "report.after-commit", "outbox.after-send"] as const;
const CASCADE_SWAPPED = [CASCADE_CHAIN[0], CASCADE_CHAIN[1], "outbox.after-attempt-commit", CASCADE_CHAIN[3]] as const;

for (const chain of [CASCADE_CHAIN, CASCADE_SWAPPED]) {
  test(`cascade: crashes chained at ${chain.join(" > ")}, then a clean recover, complete the story`, TEST_OPTIONS, async () => {
    const main = mainThatRelays();
    const exec = execThatReports();
    const { extension, conversations } = profileExecutor({ submit: true });
    let platform = createFakeMessenger();
    const base = new MemoryStorage();

    let crash = crashAt(chain[0]);
    let pivot = await startPivot({ main, exec, executor: extension, messenger: platform, storage: crash.wrap(base), testHooks: crash.hooks });
    void platform.emit({ text: "please write hello.txt" }).catch(() => undefined);
    await fell(pivot, crash);

    for (const point of chain.slice(1)) {
      platform = platform.restart();
      crash = crashAt(point);
      // A point this far into the story can be reached by Recovery's own catch-up before `startPivot` resolves (the
      // ticket is already mid-flight), in which case the crash surfaces as a rejection of `startPivot` itself, not as
      // a running session that later fails: both are the same injected kill, just caught where it actually lands.
      try {
        pivot = await startPivot({ main, exec, executor: extension, messenger: platform, storage: crash.wrap(base), testHooks: crash.hooks });
        await fell(pivot, crash);
      } catch (error) {
        await crash.hit;
        assert.equal((error as Error).message, "storage lost (injected crash)", `startPivot rejected for a reason other than the injected crash at ${point}`);
      }
    }

    platform = platform.restart();
    const telemetry = observedTelemetry();
    const startsBeforeCrash = conversations.length;
    pivot = await startPivot({ main, exec, executor: extension, messenger: platform, storage: shield(base), telemetry });
    try {
      await assertRecovered({
        pivot,
        messenger: platform,
        telemetry,
        storage: base,
        conversations,
        main,
        exec,
        startsBeforeCrash,
        reopen: () => Promise.reject(new Error("not used")),
      });
    } finally {
      await pivot.stop();
    }
  });
}

test("a crash inside Recovery (recovery.after-assignments) is just another crash: the next open finishes the story", TEST_OPTIONS, async () => {
  const main = mainThatRelays();
  const exec = execThatReports();
  const { extension, conversations } = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const firstCrash = crashAt("create.after-commit");
  const first = await startPivot({ main, exec, executor: extension, messenger, storage: firstCrash.wrap(base), testHooks: firstCrash.hooks });
  void messenger.emit({ text: "please write hello.txt" }).catch(() => undefined);
  await fell(first, firstCrash);

  const secondCrash = crashAt("recovery.after-assignments");
  const secondMessenger = messenger.restart();
  await assert.rejects(
    startPivot({ main, exec, executor: extension, messenger: secondMessenger, storage: secondCrash.wrap(base), testHooks: secondCrash.hooks }),
    /recovery\.after-assignments/,
  );
  await secondCrash.hit;

  const telemetry = observedTelemetry();
  const thirdMessenger = secondMessenger.restart();
  const third = await startPivot({ main, exec, executor: extension, messenger: thirdMessenger, storage: shield(base), telemetry });
  try {
    await assertRecovered({
      pivot: third,
      messenger: thirdMessenger,
      telemetry,
      storage: base,
      conversations,
      main,
      exec,
      reopen: () => Promise.reject(new Error("not used")),
    });
  } finally {
    await third.stop();
  }
});
