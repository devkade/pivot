import assert from "node:assert/strict";
import { test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import type { FakeMessenger } from "@pivot/extension-api/testing";
import { CoreError } from "../../src/errors.ts";
import { FAILPOINTS, type FailpointName } from "../../src/index.ts";
import {
  ACK,
  ANSWER_TEXT,
  ASK_BODY,
  askingVariant,
  askLine,
  BLOCK_BODY,
  BLOCKING_QUESTION,
  countOf,
  crashAttention,
  playAttention,
  finishStory,
  QUESTION,
  questionIds,
  reopenKilling,
  resultFor,
  statusOf,
  viewOf,
  waitStatus,
  type AttentionRecovered,
  type AttentionVariant,
  type ExecutorKit,
  type ExecQ,
  type MainQ,
} from "../attention-kit.ts";
import { post, postedTexts } from "../follow-kit.ts";
import { observedTelemetry, parseReport, parseTrigger, quiesce, shownAs, SOURCE, startPivot, type Last, type Started, withTimeout } from "../kit.ts";
import { ackText } from "../../src/messages.ts";
import { assertRecovered, crashAndReopen, shield, snapshotOf, TEST_OPTIONS } from "../recovery-kit.ts";

const postsOf = (recovered: AttentionRecovered): string[] => postedTexts(recovered.pivot, recovered.startThread);
const askedWith = (recovered: AttentionRecovered): number => recovered.main.relays().filter((relay) => relay.lines.questions.length > 0).length;

async function assertAskedOnce(recovered: AttentionRecovered, status: "attention" | "blocked"): Promise<void> {
  const text = status === "attention" ? QUESTION : BLOCKING_QUESTION;
  await waitStatus(recovered.pivot, recovered.telemetry, recovered.ticketId, status);
  await recovered.telemetry.waitFor(async () => countOf(postsOf(recovered), askLine("q1", text)) > 0, "the person to be asked");
  await withTimeout(recovered.pivot.probe.mainIdle(), "Main to finish relaying");
  assert.deepEqual(await questionIds(recovered.pivot, recovered.ticketId), ["q1"], "one item");
  assert.equal(recovered.main.relays().length, 1, "one relay");
  assert.equal(askedWith(recovered), 1);
  assert.equal(countOf(postsOf(recovered), askLine("q1", text)), 1, "the person was asked once");
}

async function assertAnsweredOnce(recovered: AttentionRecovered): Promise<void> {
  await recovered.telemetry.waitFor(async () => countOf(postsOf(recovered), resultFor("work")) > 0, "the result to be posted");
  await withTimeout(recovered.pivot.probe.mainIdle(), "Main to finish");
  assert.equal(new Set(recovered.executor.deliveries.map((delivery) => delivery.key)).size, 1, "one ledger entry handed over");
  assert.equal(countOf(recovered.exec.lastRequest(), ANSWER_TEXT), 1, "the Executor saw the answer once");
  assert.deepEqual(await questionIds(recovered.pivot, recovered.ticketId), []);
  assert.equal(countOf(postsOf(recovered), ACK), 1, "the answer was acknowledged once");
  assert.equal(countOf(postsOf(recovered), resultFor("work")), 1, "the result was posted once");
  assert.equal(askedWith(recovered), 1, "the question was relayed once");
  assert.equal((await viewOf(recovered.pivot, recovered.ticketId)).status, "completed");
}

// The e2e twin's `assertMain`: a Trigger ref is unique to that one message, so it may never repeat in a call's
// accumulated history (a replay bug); a Report ticketId legitimately repeats (a question, then the completion), so
// the bound there is the e2e twin's own "the question and the result" cap, not strict distinctness. Takes any
// `Scripted`-shaped object (MainQ or the plain `Scripted` recovery-kit's crashAndReopen uses for QR12), so it reads
// only the `conversations` log both share.
function assertMainNoDuplicates(main: { readonly conversations: readonly Last[][] }): void {
  for (const conversation of main.conversations) {
    const triggers = conversation.flatMap((message) => (message.role === "user" ? [parseTrigger(message.text)?.ref] : [])).filter((ref): ref is string => ref !== undefined);
    assert.equal(new Set(triggers).size, triggers.length, `a Trigger appeared twice in one Main call: ${JSON.stringify(triggers)}`);
    const reports = conversation.flatMap((message) => (message.role === "user" ? [parseReport(message.text)?.ticketId] : [])).filter((id): id is string => id !== undefined);
    assert.ok(reports.length <= 2, `Main was shown more Reports than the question and the result: ${JSON.stringify(reports)}`);
  }
}

// The e2e twin's `assertMain`: the relay carried the waiting status this variant ends in, exactly once; the other
// waiting status never appeared.
function assertWaitingStatusRelayedOnce(recovered: AttentionRecovered, variant: AttentionVariant): void {
  const status = askingVariant(variant) ? "attention" : "blocked";
  const other = status === "attention" ? "blocked" : "attention";
  const statuses = recovered.main
    .relays()
    .filter((relay) => relay.ticketId === recovered.ticketId)
    .map((relay) => relay.lines.status);
  assert.equal(statuses.filter((value) => value === status).length, 1, `the relay carried status "${status}" once; saw ${JSON.stringify(statuses)}`);
  assert.equal(statuses.filter((value) => value === other).length, 0, `the other waiting status "${other}" appeared; saw ${JSON.stringify(statuses)}`);
}

// The e2e twin's exact-text check (assertResolved): the ask or block variants end with exactly the start
// acknowledgement (I2, posted independently of Main), the question relay (the Report's body plus the ask line), the
// answer's acknowledgement, and the result, in that order.
function expectedPosts(recovered: AttentionRecovered, variant: AttentionVariant): string[] {
  const asking = askingVariant(variant);
  const body = asking ? ASK_BODY : BLOCK_BODY;
  const text = asking ? QUESTION : BLOCKING_QUESTION;
  return [ackText(shownAs(recovered.ticketId, "work"), "work"), `${body}\n${askLine("q1", text)}`, ACK, resultFor("work")];
}

function assertExactPosts(recovered: AttentionRecovered, expected: readonly string[]): void {
  assert.deepEqual(postsOf(recovered), expected, `thread holds ${JSON.stringify(postsOf(recovered))}`);
}

// The e2e twin's "the bot posted only inside the Ticket thread".
function assertHomeChannelEmpty(recovered: AttentionRecovered): void {
  const { messenger } = recovered;
  assert.deepEqual(messenger.posts(messenger.channel).map((entry) => entry.text), [], "no bot message in the home channel");
}

// Local counterpart of recovery-kit's `assertQuietReopen`, generalised over a raw pivot/messenger pair instead of
// `Recovered` (whose `main`/`exec` are plain `Scripted`, not `MainQ`/`ExecQ`): same quiesce-snapshot-reopen-snapshot
// shape, cumulative counters taken from the caller's own Scripted logs and executor arrays (review finding 2), so
// they survive the reopen even though `startPivot` gives the new open a fresh faux provider. Should move to the
// shared kit once a kit exists that is generic over the Scripted subtype, so attention- and follow/stop-kit stories
// can share one quiet-reopen helper instead of each carrying its own copy.
async function quietReopenCheck(
  pivot: Started,
  messenger: FakeMessenger,
  storage: Storage,
  ticketId: string,
  config: { readonly main: MainQ; readonly exec: ExecQ; readonly executor: ExecutorKit; readonly restartLimit?: number },
): Promise<{ readonly pivot: Started; readonly messenger: FakeMessenger }> {
  const counters = () => ({
    mainCalls: config.main.calls.length,
    execCalls: config.exec.calls.length,
    starts: config.executor.starts.length,
    deliveries: config.executor.deliveries.length,
  });
  await quiesce(pivot, messenger);
  const before = await snapshotOf(pivot, messenger, ticketId, counters);
  await pivot.stop();
  const nextMessenger = messenger.restart();
  const telemetry = observedTelemetry();
  const reopened = await startPivot({
    main: config.main,
    exec: config.exec,
    executor: config.executor.extension,
    messenger: nextMessenger,
    storage: shield(storage),
    ...(config.restartLimit === undefined ? {} : { restartLimit: config.restartLimit }),
    telemetry,
  });
  await quiesce(reopened, nextMessenger);
  const after = await snapshotOf(reopened, nextMessenger, ticketId, counters);
  assert.deepEqual(after.posts, before.posts, "a quiet reopen posted or changed a platform message");
  assert.deepEqual(after.reads, before.reads, "a quiet reopen changed a core read");
  for (const name of Object.keys(before.counters)) {
    assert.equal(after.counters[name], before.counters[name], `a quiet reopen moved counter "${name}"`);
  }
  return { pivot: reopened, messenger: nextMessenger };
}

async function crashed(
  point: FailpointName,
  hit: number,
  variant: AttentionVariant,
  check: (recovered: AttentionRecovered) => Promise<void>,
  options: { readonly quietReopen?: boolean } = {},
): Promise<void> {
  let recovered = await crashAttention(point, hit, variant);
  try {
    await check(recovered);
    await finishStory(recovered, variant);
    assertMainNoDuplicates(recovered.main);
    assertHomeChannelEmpty(recovered);
    // QR9 (ready-open) never asks: the item closes within the same run it opened, so there is no waiting status to
    // relay and no separate answer to acknowledge; its own `check` callback already covers that shape.
    if (variant !== "ready-open") {
      await assertAnsweredOnce(recovered);
      assertWaitingStatusRelayedOnce(recovered, variant);
      assertExactPosts(recovered, expectedPosts(recovered, variant));
    }
    if (options.quietReopen) {
      const reopened = await quietReopenCheck(recovered.pivot, recovered.messenger, recovered.storage, recovered.ticketId, {
        main: recovered.main,
        exec: recovered.exec,
        executor: recovered.executor,
      });
      recovered = { ...recovered, pivot: reopened.pivot, messenger: reopened.messenger };
    }
  } finally {
    await recovered.pivot.stop();
  }
}

test("QR1: crash before the commit of a question Report: the replayed tool call opens the item once", TEST_OPTIONS, async () => {
  await crashed("report.before-commit", 1, "ask", (recovered) => assertAskedOnce(recovered, "attention"));
});

test("QR2: crash after the attention commit of a question Report: the replay is ignored, one item, one relay, one ask (A2)", TEST_OPTIONS, async () => {
  await crashed("report.after-attention-commit", 1, "ask", (recovered) => assertAskedOnce(recovered, "attention"));
});

test("QR3: crash after the attention commit of a blocked Report: one blocking item, one relay", TEST_OPTIONS, async () => {
  await crashed("report.after-attention-commit", 1, "block", (recovered) => assertAskedOnce(recovered, "blocked"));
});

test("QR4: crash before the commit of an answer: answered once", TEST_OPTIONS, async () => {
  await crashed("deliver.before-commit", 1, "answer-ask", async () => {}, { quietReopen: true });
});

test("QR5: crash after the commit of an answer: Recovery re-drives it and the Executor sees it once", TEST_OPTIONS, async () => {
  await crashed("deliver.after-commit", 1, "answer-block", async () => {}, { quietReopen: true });
});

test("QR6: crash after the hand-over of an answer: no second submission", TEST_OPTIONS, async () => {
  await crashed("deliver.after-handoff", 1, "answer-ask", async () => {}, { quietReopen: true });
});

for (const [id, variant, status] of [
  ["QR7", "quiet-block", "blocked"],
  ["QR8", "quiet-ask", "attention"],
] as const) {
  test(`${id}: a quiescent ${status} Ticket survives two reopens: same status, no model call, no nudge, nothing relayed again`, TEST_OPTIONS, async () => {
    let recovered = await crashAttention(undefined, 1, variant);
    try {
      const calls = recovered.exec.calls.length;
      for (const open of [1, 2]) {
        await withTimeout(recovered.executor.whenStarted(open + 1), `Recovery to re-attach on open ${open}`);
        await withTimeout(recovered.pivot.probe.mainIdle(), "Main to settle");
        await assertAskedOnce(recovered, status);
        assert.equal(recovered.exec.calls.length, calls, `open ${open}: no model call`);
        assert.equal(recovered.executor.deliveries.length, 0);
        assert.equal(await statusOf(recovered.pivot, recovered.ticketId), status);
        if (open === 1) {
          await recovered.pivot.stop();
          recovered = await recovered.reopen();
        }
      }
      await finishStory(recovered, variant);
      assertMainNoDuplicates(recovered.main);
    } finally {
      await recovered.pivot.stop();
    }
  });
}

test("QR9: crash after a ready Report with a question still open: the pass aborts the latch, Completed, no open item", TEST_OPTIONS, async () => {
  await crashed(
    "report.after-commit",
    1,
    "ready-open",
    async (recovered) => {
      await recovered.telemetry.waitFor(async () => countOf(postsOf(recovered), resultFor("work")) > 0, "the result to be posted");
      await withTimeout(recovered.pivot.probe.mainIdle(), "Main to finish");
      assert.deepEqual(await questionIds(recovered.pivot, recovered.ticketId), [], "no open item");
      assert.equal(await statusOf(recovered.pivot, recovered.ticketId), "completed");
      assert.equal(countOf(postsOf(recovered), resultFor("work")), 1, "the result was posted once");
    },
    { quietReopen: true },
  );
});

test("QR10: an answered Ticket whose ready is cut off until the restart limit: faulted, one note, stale ids refused, a plain follow-up resumes into working", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const first = await playAttention("settle.before-seal", 1, "answer-ask", LIMIT);
  const { main, exec, executor, storage, ticketId, startThread } = first;
  const messenger = await reopenKilling("settle.before-seal", { main, exec, executor, base: storage, messenger: first.messenger, restartLimit: LIMIT, ticketId });
  const telemetry = observedTelemetry();
  const lastMessenger = messenger.restart();
  const again = await startPivot({ main, exec, executor: executor.extension, messenger: lastMessenger, storage: shield(storage), restartLimit: LIMIT, telemetry });
  let current = again;
  try {
    const view = await viewOf(again, ticketId);
    assert.deepEqual([view.status, view.stage, view.questions], ["faulted", "open", []]);
    assert.equal(main.calls.filter((last) => last.text.startsWith("[fault ticket")).length, 1, "one fault note");
    assert.equal(countOf(postedTexts(again, startThread), `FAULT:${ticketId}`), 1, "the person was told once");

    const stale = await post(again, startThread, "answering the old question");
    await assert.rejects(
      again.core.deliver({ ticketId, source: SOURCE, triggerId: stale.triggerId, answers: ["q1"] }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );
    await post(again, startThread, `PLAIN:${ticketId} please go on`);
    await telemetry.waitFor(async () => (await again.probe.periods(ticketId)).length === 2, "the Resume");
    assert.equal((await again.probe.periods(ticketId)).at(-1)!.reason, "resume");
    assertMainNoDuplicates(main);

    const reopened = await quietReopenCheck(again, lastMessenger, storage, ticketId, { main, exec, executor, restartLimit: LIMIT });
    current = reopened.pivot;
  } finally {
    await current.stop();
  }
});

test("QR11: crash before the seal of an answered Ticket: sealed once, no open item", TEST_OPTIONS, async () => {
  await crashed("settle.before-seal", 1, "answer-ask", async () => {}, { quietReopen: true });
});

test("QR12: the new failpoint is listed, and the S1a story (which never asks) still recovers through the kit's special case", TEST_OPTIONS, async () => {
  assert.ok(FAILPOINTS.includes("report.after-attention-commit"));
  assert.equal(new Set(FAILPOINTS).size, FAILPOINTS.length, "failpoint names are unique");
  const recovered = await crashAndReopen("report.after-attention-commit");
  await assertRecovered(recovered);
  assertMainNoDuplicates(recovered.main);
});
