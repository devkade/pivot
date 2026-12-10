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

// Recovery-only points need a prior process with a Ticket; they cannot fire in this cold-start story.
// receive.after-handover-commit only fires for `receive(trigger, { deliverTo })`, which this story does not use; the
// stop-between-commit-and-hand-over case is in receive-deliver-to.test.ts.
// The plan points fire only in a story whose Main writes a card after create_ticket, or whose person decides one;
// plan.test.ts crashes at each and the SIGKILL K-P1 point kills a real child at plan.after-commit. The owner criterion's
// decision points fire only in the held-Report story (plan-owner.test.ts crashes at both).
const PLAN_POINTS: readonly FailpointName[] = ["plan.before-commit", "plan.after-commit", "planDecision.before-commit", "planDecision.after-commit", "planCriterionDecision.before-commit", "planCriterionDecision.after-commit", "judge.after-run", "report.after-request"];
const POINTS = FAILPOINTS.filter((name) => !name.startsWith("recovery.") && name !== "receive.after-handover-commit" && !PLAN_POINTS.includes(name));

for (const point of POINTS) {
  test(`crash at ${point}#1: Recovery leaves one Ticket, one ack, one result, sealed`, TEST_OPTIONS, async () => {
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
  test(`crash at ${point}#2 (the result's Receipt): Recovery posts it once`, TEST_OPTIONS, async () => {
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
  assert.equal(recovered.exec.calls.length, 1, "replaying an accepted Report does not make another model request");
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
// Each point must still lie ahead of the story when its open starts. The first send is no longer a core start notice
// that always precedes the Executor's submit: it is Main's own start line, which races the submit, so a send point comes
// last, where it is either that line or the relayed result. The second chain ends at the send's other half, as the e2e
// test alternates on its odd repeats.
const CASCADE_CHAIN = ["create.after-commit", "exec.after-submit", "report.after-commit", "outbox.after-send"] as const;
const CASCADE_SWAPPED = [CASCADE_CHAIN[0], CASCADE_CHAIN[1], CASCADE_CHAIN[2], "outbox.after-attempt-commit"] as const;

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
        // The recovery pass after the crash may reach its next commit first and report the failed session around the same
        // injected storage error; either shape proves the kill landed at this point.
        assert.match((error as Error).message, /storage lost \(injected crash\)|Session failed after a storage error/, `startPivot rejected for a reason other than the injected crash at ${point}`);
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
