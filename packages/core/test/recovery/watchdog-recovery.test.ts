// Core crash twins for the e2e watchdog kill points (packages/e2e/test/watchdog/kill-points.ts W3, W4, W5; W7 is
// explained, not matched, at the bottom). The story assembles the real Watchdog extension
// (@pivot/extension-watchdog) over the fake messenger and MemoryStorage, exactly as watchdog.e2e.test.ts's
// `startStack` does, but drives the crash through core's own `crashAt`/`fell` instead of a SIGKILL child process.
//
// Each open ticks the Watchdog itself (its `every` is inert, as in the e2e child): one idle sighting, advance the
// clock past the stall threshold, then the tick that raises (or re-raises) the finding. The crashing open stops
// there and hands off to `fell`; every later open (child.ts's `play`) also takes one more idle tick after the raise,
// to match the real harness's three-tick shape.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { entryId, threadKey, type Clock, type WatchdogFactory } from "@pivot/extension-api";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { createWatchdog, DEFAULT_WATCHDOG_CONFIG, type Watchdog, type WatchdogEvent } from "@pivot/extension-watchdog";
import { createManualClock, type ManualClock } from "@pivot/extension-watchdog/testing";
import type { FailpointName } from "../../src/index.ts";
import { call, observedTelemetry, openedIn, parseTrigger, quiesce, say, scripted, startPivot, type ObservedTelemetry, type Scripted, type Started } from "../kit.ts";
import { assertMainNoDuplicates, assertQuietReopen, crashAt, fell, homeChannelEmpty, MAIN_START, profileExecutor, shield, TICKET_ID, TEST_OPTIONS } from "../recovery-kit.ts";

const ASK = "please write hello.txt";
const MARKER = "WD-MARKER";
const WATCH_ENTRY = "watchdog-core-test";
const STALL_MS = DEFAULT_WATCHDOG_CONFIG.stalledAfterMs + 60 * 60_000;

// The `key: value` lines of a notice body: the same shape the real Watchdog's `noticeText` writes
// (extensions/watchdog/src/notice.ts). The header lines above it never match (they hold spaces before the colon),
// so running this over the whole relayed message, not just the notice body, is safe.
function noticeFields(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const found = /^(\w+): (.*)$/.exec(line);
    if (found) fields[found[1]!] = found[2]!;
  }
  return fields;
}
const markerFor = (fields: Record<string, string>): string => `${MARKER} ${fields.kind} ${fields.ticket ?? fields.message ?? ""}`.trimEnd();

interface Notice {
  readonly ref: string;
  readonly fields: Record<string, string>;
}

function watchdogMain(notices: Notice[]): Scripted {
  let answered = false;
  return scripted((last) => {
    // Main answers in the Ticket's new thread itself, once: the core posts nothing there at creation.
    const opened = openedIn(last);
    if (opened !== undefined) {
      if (answered) return say("ok");
      answered = true;
      return call("reply", { threadKey: opened.thread, text: MAIN_START });
    }
    if (last.role === "toolResult") return say("ok");
    const trigger = parseTrigger(last.text);
    if (!trigger) return say("ok");
    if (last.text.includes("WATCHDOG NOTICE")) {
      const fields = noticeFields(last.text);
      notices.push({ ref: trigger.ref, fields });
      return call("reply", { threadKey: trigger.thread, text: markerFor(fields) });
    }
    return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
  });
}

interface WatchdogWorld {
  readonly pivot: Started;
  readonly messenger: FakeMessenger;
  readonly telemetry: ObservedTelemetry;
  readonly main: Scripted;
  readonly executor: ReturnType<typeof profileExecutor>;
  readonly notices: readonly Notice[];
  readonly events: readonly WatchdogEvent[];
  readonly startThread: string;
  // The clock and the live Watchdog of *this* open; a reopen gets its own of each (child.ts rebuilds both per process).
  readonly manual: ManualClock;
  readonly watchdog: Watchdog;
  reopen(): Promise<WatchdogWorld>;
}

async function readyToStall(pivot: Started): Promise<boolean> {
  const view = await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID });
  if (view?.stage !== "open") return false;
  // Main's own line landed in the Ticket's thread: the Ticket is open and the person was told.
  return ((await pivot.core.read({ kind: "thread", threadKey: threadKey(view.startThread) }))?.lastMessageAt ?? 0) > 0;
}

// One idle tick, then the tick that raises or re-raises the finding (its own `raised` array, never thrown): the
// shape child.ts's `play()` drives after every process start. The caller decides whether to take the extra idle
// tick child.ts always takes after that (the crashing open cannot: the process would already be dead).
async function stall(pivot: Started, telemetry: ObservedTelemetry, manual: ManualClock, watchdog: Watchdog): Promise<Watchdog["tick"] extends () => Promise<infer T> ? T : never> {
  await telemetry.waitFor(() => readyToStall(pivot), "the Ticket to be open and acknowledged");
  assert.equal((await watchdog.tick()).raised.length, 0, "nothing is stalled at the first sighting");
  manual.advance(STALL_MS);
  return watchdog.tick();
}

// Plays the story up to and including the crash, then returns the first recovery open (undriven: nothing has
// ticked it yet), exactly as `crashAndReopen` returns an undriven reopen.
async function playWatchdogStall(point: FailpointName, hit: number): Promise<WatchdogWorld> {
  // `submit: true`: the Executor hands the brief to its conversation so the Assignment is a live, checkpointed
  // Durable task, not a start() call that returns with nothing pending. The faux exec model below answers with
  // plain text (no `report` tool call), so the Ticket still never reports: the model turn ends and the Assignment
  // stays open, exactly the stalled scenario, but a reopen resumes the live conversation instead of calling
  // `extension.start` again.
  const executor = profileExecutor({ submit: true });
  const exec = scripted(() => say("nothing to do"));
  const notices: Notice[] = [];
  const main = watchdogMain(notices);
  const events: WatchdogEvent[] = [];
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const buildFactory = (manual: ManualClock, out: { watchdog?: Watchdog }): WatchdogFactory => (reader) => {
    const clock: Clock = { now: manual.now, every: () => ({ cancel() {} }) };
    const inner = createWatchdog({ reader, clock, config: { entry: WATCH_ENTRY }, onEvent: (event) => events.push(event) });
    out.watchdog = inner;
    return inner;
  };

  const manual0 = createManualClock(Date.now());
  const built0: { watchdog?: Watchdog } = {};
  const crash = crashAt(point, hit);
  const telemetry = observedTelemetry();
  const first = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: crash.wrap(base),
    testHooks: crash.hooks,
    watchdogs: [buildFactory(manual0, built0)],
    telemetry,
  });
  await messenger.emit({ text: ASK });
  await telemetry.waitFor(async () => (await first.core.read({ kind: "ticket", ticketId: TICKET_ID })) !== undefined, "the Ticket to be created");
  const view = await first.core.read({ kind: "ticket", ticketId: TICKET_ID });
  const startThread = view!.startThread;
  await executor.whenStarted(1);

  await stall(first, telemetry, manual0, built0.watchdog!);
  await fell(first, crash);

  const open = async (platform: FakeMessenger): Promise<WatchdogWorld> => {
    const reopenedTelemetry = observedTelemetry();
    const manual = createManualClock(Date.now());
    const built: { watchdog?: Watchdog } = {};
    const pivot = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: platform,
      storage: shield(base),
      watchdogs: [buildFactory(manual, built)],
      telemetry: reopenedTelemetry,
    });
    return { pivot, messenger: platform, telemetry: reopenedTelemetry, main, executor, notices, events, startThread, manual, watchdog: built.watchdog!, reopen: () => open(platform.restart()) };
  };
  return open(messenger.restart());
}

// Drives a recovery open the way every `recover` process in child.ts's `play()` does (idle, raise/re-raise, one
// more idle tick), then waits for the notice to be fully posted and every Receipt final (child.ts's `noticedDone`).
async function driveRecovery(world: WatchdogWorld): Promise<readonly string[]> {
  const raisedTick = await stall(world.pivot, world.telemetry, world.manual, world.watchdog);
  await world.watchdog.tick();
  await world.telemetry.waitFor(async () => {
    const view = await world.pivot.core.read({ kind: "ticket", ticketId: TICKET_ID });
    if (view?.stage !== "open") return false;
    const posted = world.messenger.posts(threadKey(world.startThread)).map((post) => post.text);
    if (!posted.some((text) => text.startsWith(MARKER))) return false;
    return (await world.pivot.probe.pendingReceipts()).length === 0;
  }, "the notice to be posted and every Receipt final");
  return raisedTick.raised;
}

// e2e's assertWatchdog, narrowed to what a fake messenger and MemoryStorage can show. See the report's mapping
// table for each e2e assertion this does not carry and why. Returns the stable finding id for the caller's own checks.
async function assertWatchdogRecovered(world: WatchdogWorld): Promise<string> {
  await quiesce(world.pivot, world.messenger);
  const view = await world.pivot.core.read({ kind: "ticket", ticketId: TICKET_ID });
  assert.equal(view?.stage, "open", "the Ticket is still open");
  assert.equal(view?.latestReport, undefined, "the Ticket never reported");
  assert.deepEqual((await world.pivot.core.read({ kind: "open-tickets" })).map((t) => t.ticketId), [TICKET_ID], "open-tickets still lists it");
  assert.deepEqual(await world.pivot.probe.pendingReceipts(), [], "no pending Receipt");
  assert.ok(((await world.pivot.core.read({ kind: "thread", threadKey: threadKey(world.startThread) }))?.lastMessageAt ?? 0) > 0, "the Ticket's thread heard from Main");

  const findingIds = world.events.flatMap((event) => (event.type === "raised" ? [event.id] : []));
  assert.ok(findingIds.length >= 1, "the Watchdog raised a finding");
  assert.equal(new Set(findingIds).size, 1, "every raise, across every open, used the same id (a stable id)");
  const findingId = findingIds[0]!;
  // The anchor is the newest thing the Ticket itself did or said: its last Report (`r<at>`), its Executor's newest entry
  // (`a<at>`, #710), or neither yet (`none`). A Ticket that never reported but has a conversation names its last entry.
  assert.match(findingId, new RegExp(`^stalled:${TICKET_ID}:1:(?:a\\d+|r\\d+|none)$`), "the id is the Ticket, its Assignment and the newest thing it did or said");

  const disposition = await world.pivot.core.read({ kind: "disposition", source: { entry: entryId(WATCH_ENTRY) }, triggerId: findingId });
  assert.equal(disposition?.kind, "main-session", "the core relayed the notice to the Main Session");

  assert.equal(world.notices.length, 1, "Main saw the notice once (so the core accepted the Trigger at most once: a second accept would reach Main a second time)");
  assert.equal(world.notices[0]!.ref, `${WATCH_ENTRY}:${findingId}`, "the ref Main saw names the Watchdog source and the finding");

  const posted = world.messenger.posts(threadKey(world.startThread)).map((post) => post.text);
  const isMarker = (text: string) => text.startsWith(`${MARKER} stalled-ticket `);
  assert.equal(posted.filter((text) => text === MAIN_START).length, 1, `one start line, from Main; thread holds ${JSON.stringify(posted)}`);
  assert.equal(posted.filter(isMarker).length, 1, `the marker is in the Ticket thread exactly once; thread holds ${JSON.stringify(posted)}`);
  assert.equal(posted.length, 2, `no other bot message; thread holds ${JSON.stringify(posted)}`);
  homeChannelEmpty(world.messenger);

  const ref = `${WATCH_ENTRY}:${findingId}`;
  const lastConversation = world.main.conversations.at(-1)!;
  assert.equal(lastConversation.filter((message) => message.text.includes(ref)).length, 1, "the Watchdog Trigger's ref appears once in Main's final conversation");
  assertMainNoDuplicates(world.main);
  return findingId;
}

// `starts` is deliberately not compared: the Ticket never reports, so its Assignment stays open and the Executor's
// conversation reattaches (one more `extension.start`) on every resume, reported or not. That reattach is internal
// plumbing for an open Assignment, not a user-visible effect, so the quiet-reopen contract here is the platform
// posts and core reads below, the same two `assertQuietReopen` always compares, plus the counters an open Ticket's
// resume genuinely holds still: Main's calls, the notices Main saw, and the finding raises.
const counters = (world: WatchdogWorld) => (): Record<string, number> => ({
  mainCalls: world.main.calls.length,
  notices: world.notices.length,
  raises: world.events.filter((event) => event.type === "raised").length,
});

test("W3: crash at receive.after-commit#2 (the Watchdog's own notice): the finding is stable and re-raised as a duplicate", TEST_OPTIONS, async () => {
  let world = await playWatchdogStall("receive.after-commit", 2);
  try {
    const raised = await driveRecovery(world);
    const findingId = await assertWatchdogRecovered(world);
    assert.ok(raised.includes(findingId), "the recovery open raised the finding again");
    assert.equal(world.notices.length, 1, "the core answered the re-raise as a duplicate (Main never saw it twice)");
    world = await assertQuietReopen(world, counters(world), TICKET_ID);
  } finally {
    await world.pivot.stop();
  }
});

// Hit 2: Main's own start line in the new thread is the first `reply` (the core posts nothing at creation).
test("W4: crash at reply.after-receipt-commit#2 (the notice's reply)", TEST_OPTIONS, async () => {
  let world = await playWatchdogStall("reply.after-receipt-commit", 2);
  try {
    await driveRecovery(world);
    await assertWatchdogRecovered(world);
    world = await assertQuietReopen(world, counters(world), TICKET_ID);
  } finally {
    await world.pivot.stop();
  }
});

test("W5: crash at outbox.after-send#2 (sending the notice's reply)", TEST_OPTIONS, async () => {
  let world = await playWatchdogStall("outbox.after-send", 2);
  try {
    await driveRecovery(world);
    await assertWatchdogRecovered(world);
    world = await assertQuietReopen(world, counters(world), TICKET_ID);
  } finally {
    await world.pivot.stop();
  }
});

// W7 ("watchdog.after-raise#1", the progress scenario) is not matched: the failpoint it crashes at is the
// Watchdog extension's own test hook (`WatchdogOptions.hooks.afterRaise`, extensions/watchdog/src/watchdog.ts),
// not one of core's `FAILPOINTS` (packages/core/src/failpoints.ts has no `watchdog.*` entry). `crashAt`/`fell` only
// hook core's own failpoint table, so there is no way to make core itself die exactly there; the closest thing core
// can do is what W3-W5 above already do, crash inside the core-side consequences of a raise. The e2e test's own
// value is specifically the hook landing inside `createWatchdog`'s `afterRaise` extension point, which has no core
// counterpart to crash at all.
