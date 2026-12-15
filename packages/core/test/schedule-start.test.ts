// #692: the schedule the person set with a standing brief that starts work. At 03:00 KST on 2026-12-14 the bug-batch
// schedule's fire reached Main and Main's create_ticket answered `unknown_trigger`. This is that morning with the real
// schedule Source: what it fires, the Trigger it raises and the ref Main copies from the card.
import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey, type SourceContext } from "@pivot/extension-api";
// By path, not by package: a core test reaches the bundled schedule extension the way the host's own tests do, so the
// core needs no dependency on an extension it must not import in `src/` (check:deps B1).
import { commitScheduleState, createSchedule, type ScheduleItem } from "../../../extensions/schedule/src/index.ts";
import { createManualClock } from "../../../extensions/schedule/src/testing.ts";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, parseTrigger, say, scripted, startPivot } from "./kit.ts";

const START_MS = Date.UTC(2026, 11, 13, 18, 0, 0); // 03:00 KST, 2026-12-14
const MINUTE = 60_000;

// One schedule of this entry, as `schedule_set` writes it: a standing brief that names work is what `mayStart` records.
const bugBatch = (extra: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: "s1",
  name: "bug batch",
  request: "every morning at 03:00 run the bug batch",
  rule: { kind: "once", atMs: START_MS + MINUTE },
  zone: "Asia/Seoul",
  brief: "run the bug batch and start a Ticket for each bug it finds",
  target: { kind: "main" },
  state: "active",
  nextDueMs: START_MS + MINUTE,
  failures: 0,
  createdAt: START_MS,
  updatedAt: START_MS,
  ...extra,
});

// A core with the real schedule entry in it, one schedule stored and due, and Main calling create_ticket with the ref
// the fire's card shows. `mayStart` is the person's standing permission for that fire to start work.
async function fireAndAnswer(mayStart: boolean) {
  const clock = createManualClock(START_MS);
  let store: SourceContext["store"] | undefined;
  const schedule = createSchedule({
    entry: "schedule",
    clock,
    timeZone: "Asia/Seoul",
    config: { tickMs: 60 * MINUTE },
    notifyThread: threadKey("fake:home"),
    onStart: (given) => {
      store = given;
    },
  });
  const main = scripted((last) => {
    if (last.role === "toolResult") return say("ok");
    const trigger = parseTrigger(last.text);
    if (trigger !== undefined && last.text.includes("[event schedule s1]")) {
      return call("create_ticket", { triggerRef: trigger.ref, brief: "fix the bug the batch found" });
    }
    return say("ok");
  });
  // The host names every entry id as itself in its identity map (compose.ts `identityMapOf`), so the ref's first
  // `schedule:` also reads as a pre-03 deployment instance; the map is what the tool consults.
  const pivot = await startPivot({ main, executor: createFakeExecutor(), sources: [schedule], migrateIdentity: { schedule: "schedule" } });
  await commitScheduleState(store!, (state) => ({ ...state, seq: 1, items: [bugBatch(mayStart ? { mayStart: true } : {})] }));
  clock.advance(MINUTE);
  await schedule.sweep();
  await pivot.probe.mainIdle();
  // What create_ticket answered, as Main read it in its next turn.
  const answered = (main.conversations.at(-1) ?? []).filter((message) => message.role === "toolResult").map((message) => message.text);
  return { pivot, answered, main };
}

test("a schedule whose standing brief starts work creates the Ticket it asks for", { timeout: 30_000 }, async () => {
  const { pivot, answered, main } = await fireAndAnswer(true);
  try {
    assert.match(answered[0] ?? "", /^ticket \S+ created;/, `the fire's own brief starts a Ticket: ${answered[0]}`);
    assert.match(main.calls[0]!.text, /may start tickets: yes/, "the fire's own text tells Main the schedule may start Tickets");
    const tickets = await pivot.core.read({ kind: "open-tickets" });
    assert.equal(tickets.length, 1, "one fire, one Ticket");
    assert.equal(tickets[0]!.brief, "fix the bug the batch found");
  } finally {
    await pivot.stop();
  }
});

test("a schedule that was not given the permission starts no Ticket, and the fire says so", { timeout: 30_000 }, async () => {
  const { pivot, answered, main } = await fireAndAnswer(false);
  try {
    assert.ok(
      answered[0]?.startsWith("no_start_permission:"),
      `a fire without the permission starts nothing: ${answered[0]}`,
    );
    assert.equal((await pivot.core.read({ kind: "open-tickets" })).length, 0, "no Ticket was opened");
    assert.match(
      main.calls[0]!.text,
      /may start tickets: no/,
      "the fire's own text tells Main the schedule may not start Tickets",
    );
  } finally {
    await pivot.stop();
  }
});
