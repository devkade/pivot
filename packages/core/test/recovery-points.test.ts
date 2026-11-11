import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { FAILPOINTS, type FailpointName } from "../src/index.ts";
import { observedTelemetry, startPivot } from "./kit.ts";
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
} from "./recovery-kit.ts";

// Every point of the closed list except four. recovery.after-assignments only exists once a pass has run (see the cascade).
// receive.after-fanout-commit, handback.after-commit and recovery.after-release only fire with routing.fanout on, which
// this story does not use: packages/core/test/fanout.test.ts crashes at receive.after-fanout-commit twice, once with a
// replayed receive (F1-crash) and once with a plain reopen and no replay at all (F4b-handover, F4b-handover-gone), and
// at handback.after-commit (F4-handback); packages/core/test/fanout-faulted-reachability.test.ts crashes at
// recovery.after-release (F3b-release-kill); each proving the replay or the reopen completes what the crashed commit
// started.
const POINTS = FAILPOINTS.filter(
  (name) => name !== "recovery.after-assignments" && name !== "receive.after-fanout-commit" && name !== "handback.after-commit" && name !== "recovery.after-release",
);

for (const point of POINTS) {
  test("crash at " + point + "#1: Recovery leaves one Ticket, one ack, one result, sealed", TEST_OPTIONS, async () => {
    const recovered = await crashAndReopen(point, 1);
    try {
      await assertRecovered(recovered);
    } finally {
      await recovered.pivot.stop();
    }
  });
}

const SECOND_HITS: readonly FailpointName[] = ["outbox.after-attempt-commit", "outbox.after-send", "outbox.after-status-commit"];
for (const point of SECOND_HITS) {
  test("crash at " + point + "#2 (the result's Receipt): Recovery posts it once", TEST_OPTIONS, async () => {
    const recovered = await crashAndReopen(point, 2);
    try {
      await assertRecovered(recovered);
    } finally {
      await recovered.pivot.stop();
    }
  });
}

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
