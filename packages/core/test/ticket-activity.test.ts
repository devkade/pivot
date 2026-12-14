import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import fc from "fast-check";
import type { TicketActivity, TicketView } from "../src/api.ts";
import { ticketIdOf } from "../src/ids.ts";
import { watchdogReaderOf } from "../src/watchdogs.ts";
import { ticketIdFrom } from "./ticket-alias-kit.ts";
import { ACTIVITY_ARGUMENT_MAX, ACTIVITY_TEXT_MAX, activityText, ageOf, formatPage, formatTicket, TOOL_OUTPUT_MAX } from "../src/view-text.ts";
import { call, deferred, say, scripted, SOURCE, startPivot, withTimeout, workDirEnv, type Started } from "./kit.ts";
import { parseTicketDetail, parseTicketList } from "./read-format.ts";
import { clockAt, mainForReads, T0, type MainReads } from "./read-kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";

// `read_tickets` shows what an open Ticket's Executor is doing, from Durable's run and task records, so Main can tell a
// Ticket that is still working (a long `pnpm test`, say) from one where nothing runs. Nothing here comes from a Report.

const MINUTE = 60_000;

// The tool's text, through Main, exactly as the model reads it.
async function readTickets(pivot: Started, main: MainReads, args: Record<string, unknown> = {}): Promise<string> {
  const before = main.readResults.length;
  await pivot.messenger.emit({ text: `CALL:read_tickets ${JSON.stringify(args)}`, addressed: true });
  await withTimeout(main.whenReadResults(before + 1), "the read_tickets result");
  await withTimeout(pivot.probe.mainIdle(), "Main to finish the call");
  return main.readResults[before]!;
}

async function activityWhen(pivot: Started, ticketId: string, done: (activity: TicketActivity | undefined) => boolean, what: string): Promise<TicketView> {
  return withTimeout(
    (async () => {
      for (;;) {
        const view = await pivot.core.read({ kind: "ticket", ticketId, activity: true });
        if (view !== undefined && done(view.activity)) return view;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    })(),
    what,
    20_000,
  );
}

test("TA1: a tool call in flight shows with its argument and its age, in the detail and in the list, by slug-id and bare id", TEST_OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-activity-"));
  const gate = join(dir, "go");
  // Longer than ACTIVITY_ARGUMENT_MAX on every platform: the temporary directory's length differs (short on Linux).
  const command = `while [ ! -f '${gate}' ]; do sleep 0.05; done; echo built ${"x".repeat(ACTIVITY_ARGUMENT_MAX)}`;
  try {
    const clock = clockAt(T0);
    const main = mainForReads();
    const executor = scripted((last, index) => {
      if (index === 0) return call("bash", { command });
      return call("report", { state: "ready", text: "built", evidence: last.text });
    });
    const messenger = createFakeMessenger({ now: clock.now });
    const pivot = await startPivot({ main, exec: executor, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home"), maxTurns: 120 }, env: workDirEnv, messenger, now: clock.now });
    try {
      const trigger = await messenger.emit({ text: "build it", addressed: false });
      const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
      await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "Run the long build", slug: "long-build" });
      const view = await activityWhen(pivot, ticketId, (activity) => activity?.run?.tool !== undefined, "the bash call to show as in flight");
      const displayId = view.displayId;
      assert.equal(displayId, "T-1", "the slug-id differs from the bare id");
      assert.equal(view.activity?.run?.tool?.name, "bash");
      assert.equal(view.activity?.run?.tool?.since, T0, "the tool's start is the task's start on the core's clock");
      assert.equal(view.activity?.run?.maxTurns, 120);
      const watched = (await watchdogReaderOf(pivot.core).openTickets()).find((ticket) => ticket.ticketId === ticketId);
      assert.equal(watched?.executorRunning, true, "the Watchdog sees the same real in-flight call without a heartbeat");
      // Off unless asked for: cards and compaction get the view they always got.
      assert.equal("activity" in ((await pivot.core.read({ kind: "ticket", ticketId })) ?? {}), false);
      assert.equal((await pivot.core.read({ kind: "tickets" })).items.some((item) => "activity" in item), false);

      clock.advance(18 * MINUTE);
      const shown = `bash "${command.slice(0, ACTIVITY_ARGUMENT_MAX - 3)}..." for 18m`;
      for (const id of [displayId, ticketId]) {
        const detail = parseTicketDetail(await readTickets(pivot, main, { ticketId: id }));
        assert.equal(detail.ticketId, ticketIdFrom(displayId), `${id} resolves`);
        assert.equal(detail.activity, `turn ${view.activity?.run?.turns}/120; in flight: ${shown}`);
      }
      const listed = parseTicketList(await readTickets(pivot, main)).items.find((item) => item.ticketId === ticketId);
      assert.equal(listed?.activity, `${shown}; turn ${view.activity?.run?.turns}/120`);

      writeFileSync(gate, "");
      await pivot.core.stop({ ticketId });
    } finally {
      await pivot.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("59d96c69: built-in Assignments run with the configured turn cap, and with none by default (#700)", TEST_OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-turn-limit-"));
  try {
    const caps = fc.option(fc.oneof(fc.integer({ min: 116, max: 124 }), fc.integer({ min: 1, max: 250 })), { nil: undefined });
    await fc.assert(fc.asyncProperty(caps, async (cap) => {
      const finish = deferred();
      const exec = scripted(async () => {
        await finish.promise;
        return call("report", { state: "ready", text: "done" });
      });
      const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home"), ...(cap === undefined ? {} : { maxTurns: cap }) };
      const pivot = await startPivot({ main: mainForReads(), exec, builtin });
      try {
        const trigger = await pivot.messenger.emit({ text: "work", addressed: false });
        const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
        await withTimeout(exec.whenCalls(1), "the Executor model to start");
        const view = await pivot.core.read({ kind: "ticket", ticketId, activity: true });
        assert.equal(view?.activity?.run?.maxTurns, cap, "a run carries a turn cap only when one is configured");
      } finally {
        finish.resolve();
        await pivot.stop();
      }
    }), { seed: 599669, numRuns: 16, examples: [[undefined], [1], [119], [120], [121]] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// An Executor whose conversation allows `maxTurns` tool rounds and runs no self-check loop: a run the cap cuts off stays
// cut off, which is the state ("silent, nothing running") Main has to be able to tell apart from a long tool call.
function cappedExecutor(maxTurns: number) {
  const profile = profileExecutor({ submit: true });
  const base = profile.extension.agentProfile!;
  return { ...profile, extension: { ...profile.extension, agentProfile: (...args: Parameters<typeof base>) => ({ ...base(...args), maxTurns }) } };
}

test("TA2: a run the turn cap cut off reads as no run in flight, ended turn_limit; a run that answered reads as answered", TEST_OPTIONS, async () => {
  const clock = clockAt(T0);
  const main = mainForReads();
  const exec = scripted((last) => (last.text.startsWith("chat") ? say("nothing to do yet") : call("progress", { text: "Inspection changed the scope." })));
  const executor = cappedExecutor(1);
  const messenger = createFakeMessenger({ now: clock.now });
  const pivot = await startPivot({ main, exec, executor: executor.extension, messenger, now: clock.now });
  try {
    const start = async (brief: string) => {
      const trigger = await messenger.emit({ text: brief, addressed: false });
      await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
      return ticketIdOf(SOURCE, trigger.triggerId, 0);
    };
    const capped = await start("work until the cap");
    const cut = await activityWhen(pivot, capped, (activity) => activity?.lastRun !== undefined, "the capped run to end");
    const { lastActivityAt, ...rest } = cut.activity ?? {};
    assert.deepEqual(rest, { lastRun: { ended: "turn_limit", detail: "1 turn" } });
    assert.equal(typeof lastActivityAt, "number", "the newest entry's time is the Ticket's last activity, which the Watchdog's stall clock counts from (#710)");
    const quiet = await start("chat a little");
    await activityWhen(pivot, quiet, (activity) => activity?.lastRun !== undefined, "the idle run to end");

    const detail = parseTicketDetail(await readTickets(pivot, main, { ticketId: capped }));
    assert.equal(detail.activity, "no run in flight; last run ended turn_limit (1 turn)");
    assert.equal(parseTicketDetail(await readTickets(pivot, main, { ticketId: quiet })).activity, "no run in flight; last run answered");
    const listed = parseTicketList(await readTickets(pivot, main)).items;
    assert.equal(listed.find((item) => item.ticketId === capped)?.activity, "idle; last run ended turn_limit (1 turn)");
    assert.equal(listed.find((item) => item.ticketId === quiet)?.activity, "idle; last run answered");
  } finally {
    await pivot.stop();
  }
});

test("an external Executor in flight reports unavailable activity in both list and detail", TEST_OPTIONS, async () => {
  const main = mainForReads();
  const started = deferred();
  const finish = deferred();
  const external = createFakeExecutor();
  const executor = {
    ...external,
    async start(...args: Parameters<typeof external.start>) {
      await external.start(...args);
      started.resolve();
    },
  };
  const pivot = await startPivot({ main, executor });
  try {
    const trigger = await pivot.messenger.emit({ text: "work externally", addressed: false });
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    external.script(ticketId, [{ state: "progress", text: "external work" }], { gate: finish.promise });
    await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "Run external work" });
    await withTimeout(started.promise, "the external Executor to start");

    const detail = parseTicketDetail(await readTickets(pivot, main, { ticketId }));
    const listed = parseTicketList(await readTickets(pivot, main)).items.find((item) => item.ticketId === ticketId);
    assert.deepEqual([detail.activity, listed?.activity], ["activity unavailable", "activity unavailable"]);
  } finally {
    finish.resolve();
    await external.settle();
    await pivot.stop();
  }
});

// The text before activity existed, by `find_tickets` and `read_ticket` on main for these very inputs: list and detail
// mode keep every line of it, and add only the `activity:` line of an open Ticket.
const BUILD_ACTIVITY: TicketActivity = { run: { turns: 87, maxTurns: 120, tool: { name: "bash", since: T0, argument: "pnpm run test:unit" } } };
const OPEN_ITEM = {
  ticketId: "0000000000000001",
  displayId: "long-build-0000000000000001",
  title: "Run the long build",
  status: "working",
  stage: "open",
  startThread: "chat:c1",
  threads: ["chat:c1"],
  startedAt: T0,
  updatedAt: T0 + MINUTE,
  assignments: 1,
  questions: [{ id: "q1", text: "Which branch?", blocking: false, askedAt: T0 }],
  activity: BUILD_ACTIVITY,
} as const;
const PAGE = {
  total: 2,
  asOf: T0 + 18 * MINUTE,
  counts: { working: 1, attention: 0, blocked: 0, idle: 0, completed: 1, dropped: 0, stopped: 0, faulted: 0 },
  items: [
    { ...OPEN_ITEM, latest: "progress: running the unit suite" },
    { ticketId: "0000000000000002", displayId: "0000000000000002", title: "Done thing", status: "completed", stage: "completed", startThread: "chat:c2", threads: ["chat:c2", "chat:c3"], startedAt: T0, updatedAt: T0, assignments: 2, latest: "ready: shipped", questions: [] },
  ],
} as never;
const BEFORE_LIST = [
  "tickets: showing 2 of 2 matching; asof 2023-11-14T22:31:20.000Z",
  "counts: working 1, attention 0, blocked 0, idle 0, completed 1, dropped 0, stopped 0, faulted 0",
  'ticket long-build-0000000000000001 (working) "Run the long build"',
  "  threads: start chat:c1",
  "  started: 2023-11-14T22:13:20.000Z; updated: 2023-11-14T22:14:20.000Z; assignments: 1",
  "  latest: progress: running the unit suite",
  "  question: q1 (non-blocking): Which branch?",
  'ticket 0000000000000002 (completed) "Done thing"',
  "  threads: start chat:c2; attached chat:c3",
  "  started: 2023-11-14T22:13:20.000Z; updated: 2023-11-14T22:13:20.000Z; assignments: 2",
  "  latest: ready: shipped",
];
const BEFORE_DETAIL = [
  'ticket long-build-0000000000000001 (working) "Run the long build"',
  "stage: open",
  "threads: start chat:c1",
  "started: 2023-11-14T22:13:20.000Z; updated: 2023-11-14T22:14:20.000Z; assignments: 1",
  "brief: Run the long build and report",
  "latest report: progress at 2023-11-14T22:14:20.000Z: running the unit suite",
  "question: q1 (non-blocking) asked 2023-11-14T22:13:20.000Z: Which branch?",
];
const withLine = (lines: readonly string[], at: number, line: string): string => [...lines.slice(0, at), line, ...lines.slice(at)].join("\n");

test("TA3: list and detail mode are the old find_tickets and read_ticket text plus one activity line for an open Ticket", () => {
  assert.equal(formatPage(PAGE), withLine(BEFORE_LIST, 5, '  activity: bash "pnpm run test:unit" for 18m; turn 87/120'));
  const view = { ...OPEN_ITEM, brief: "Run the long build\nand report", latestReport: { ticketId: OPEN_ITEM.ticketId, state: "progress", text: "running the unit suite", receivedAt: T0 + MINUTE } } as never;
  assert.equal(formatTicket(view, T0 + 18 * MINUTE), withLine(BEFORE_DETAIL, 5, 'activity: turn 87/120; in flight: bash "pnpm run test:unit" for 18m'));
  const ended = { ...(view as object), status: "completed", stage: "completed", activity: undefined } as never;
  assert.equal(formatTicket(ended, T0).includes("activity:"), false, "an ended Ticket has no activity line");
});

test("TA4: each activity reads as a person would say it, ages from start times against the reader's clock", () => {
  const now = T0 + 2 * 60 * MINUTE + 5 * MINUTE;
  assert.equal(activityText({ run: { turns: 3, generationSince: now - 45_000 } }, now), "turn 3; in flight: model call for 45s");
  assert.equal(activityText({ run: { turns: 3, maxTurns: 120 } }, now), "turn 3/120; in flight: between steps");
  assert.equal(activityText({ run: { turns: 9, tool: { name: "codemode", since: T0 } } }, now), "turn 9; in flight: codemode for 2h 5m");
  assert.equal(activityText({ lastRun: { ended: "model_error", detail: "provider overloaded" } }, now), "no run in flight; last run ended model_error (provider overloaded)");
  assert.equal(activityText({ lastRun: { ended: "aborted" } }, now), "no run in flight; last run ended aborted");
  assert.equal(activityText(undefined, now), "no run yet");
  assert.deepEqual([ageOf(T0, T0 - 5_000), ageOf(T0, T0 + 59_999), ageOf(T0, T0 + 60_000), ageOf(T0, T0 + 60 * MINUTE)], ["0s", "59s", "1m", "1h 0m"]);
});

test("TA5: the size caps hold: an activity value stays under ACTIVITY_TEXT_MAX and a full list of busy Tickets under TOOL_OUTPUT_MAX", () => {
  const huge = "x".repeat(5000);
  const loud: TicketActivity[] = [
    { run: { turns: 119, maxTurns: 120, tool: { name: huge, since: T0, argument: huge } } },
    { lastRun: { ended: huge, detail: huge } },
  ];
  for (const activity of loud) {
    const value = activityText(activity, T0 + 99 * 60 * MINUTE);
    assert.ok(value.length <= ACTIVITY_TEXT_MAX, `${value.length} characters`);
  }
  assert.ok(ACTIVITY_ARGUMENT_MAX < ACTIVITY_TEXT_MAX);
  const items = Array.from({ length: 25 }, (_, index) => ({ ...OPEN_ITEM, ticketId: `${index}`.padStart(16, "0"), displayId: `${index}`, title: "t".repeat(80), activity: loud[0] }));
  const text = formatPage({ ...(PAGE as object), total: 25, items } as never);
  assert.ok(text.length <= TOOL_OUTPUT_MAX, `${text.length} characters`);
  assert.match(text, /^truncated: showing \d+ of 25$/m);
});
