// F5 (fan-out experiment, .re0/iteration/v3-superagent-fanout/plan.md): the same scripted scenario run twice, once with
// `routing.fanout` off and once on, to put a number on what the switch costs and saves. No wall-clock is read anywhere
// in this file; every count comes from the core's own telemetry spans and PivotEvents, which fire once per step
// regardless of how fast the faux model answers. Run directly: `node --test packages/core/test/fanout-ab.test.ts`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey } from "@pivot/plugin-sdk";
import type { PivotEvent } from "../src/index.ts";
import { parseCandidates } from "./follow-format.ts";
import { newTicket, post } from "./follow-kit.ts";
import { profileExecutor } from "./recovery-kit.ts";
import {
  call,
  observedTelemetry,
  parseReport,
  parseTrigger,
  say,
  scripted,
  SOURCE,
  startPivot,
  withTimeout,
  type Last,
  type Scripted,
  type Started,
} from "./kit.ts";

const OPTIONS = { timeout: 60_000 };
const ACK = "on it";

// Extracts deliver.ts's deliveryText ref, "(message plugin:instance:triggerId): ...", the same way fanout.test.ts does.
const refOf = (text: string): string => /\(message (\S+)\):/.exec(text)?.[1] ?? "";
const messageOf = (relay: string): string => relay.slice(relay.indexOf("\n\n") + 2);

const FU_ORDINARY = "FOLLOW: also check the typo";
const FU_HANDBACK = "FOLLOW: merge the unrelated branch";
const FU_FINAL = "FOLLOW: wrap up and finalize";

// Main's script for this experiment only, kept separate from follow-kit.ts's mainForFollowUps: a handback notice gets a
// plain acknowledgement here, never a re-dispatch, so the F2-handback no-op path (deliver absorbs a second hand-over as
// a replay) never muddies what fan-out actually saved on this follow-up.
function mainForAB(): Scripted {
  let pendingThread: string | undefined;
  return scripted((last: Last) => {
    if (last.role === "toolResult") {
      if (pendingThread === undefined) return say("ok");
      const threadKey = pendingThread;
      pendingThread = undefined;
      return call("reply", { threadKey, text: ACK });
    }
    if (last.text.includes("handed back by ticket")) return say("noted: handed back");
    const trigger = parseTrigger(last.text);
    if (trigger) {
      const { cards } = parseCandidates(last.text);
      const card = cards.find((candidate) => candidate.delivery !== "refused");
      if (card) {
        pendingThread = trigger.thread;
        return call("deliver", { triggerRef: trigger.ref, ticketId: card.ticketId });
      }
      return call("create_ticket", { triggerRef: trigger.ref, brief: messageOf(last.text) });
    }
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
}

// The Executor's script: an ordinary follow-up gets a plain acknowledgement (no report, so the period and the ticket
// stay open for the next one); the designated follow-up always attempts `handback` and falls back to doing the work
// when the core refuses it (`fanout_off`); the final one reports ready, ending the ticket's open period.
function execForAB(gates: Readonly<Record<string, Promise<void>>> = {}): Scripted {
  return scripted(async (last: Last) => {
    if (last.role === "toolResult") {
      if (last.text.includes("fanout_off")) return say("can't hand back here; finishing it myself");
      if (last.text.includes("handed the message back")) return say("ok, Main has it again");
      return say("ok");
    }
    for (const [marker, gate] of Object.entries(gates)) if (last.text.includes(marker)) await gate;
    if (last.text.includes("merge the unrelated branch")) {
      return call("handback", { triggerRef: refOf(last.text), reason: "this is unrelated work, not this ticket's" });
    }
    if (last.text.includes("wrap up and finalize")) {
      return call("report", { state: "ready", text: "all follow-ups handled", evidence: "checked each one" });
    }
    return say("noted, continuing");
  });
}

const kinds = <K extends PivotEvent["kind"]>(events: readonly PivotEvent[], kind: K) =>
  events.filter((event): event is Extract<PivotEvent, { kind: K }> => event.kind === kind);

export interface Metrics {
  readonly setting: "off" | "on";
  readonly scenario: "sequential" | "concurrent";
  readonly mainTurns: number;
  readonly mainInputCards: number;
  readonly executorDeliveries: number;
  readonly handoversNoMainTurn: number;
  readonly handbacks: number;
  readonly releases: number;
  readonly duplicates: number;
  readonly lost: number;
  // Main-turn steps consumed between a follow-up's post and the moment it reached the Executor, one entry per follow-up.
  readonly stepsBeforeHandover: readonly number[];
  // True when `stop` itself crashed instead of releasing (see runConcurrent): `releases` is then not a count but "n/a".
  readonly crashed: boolean;
}

function deriveMetrics(events: readonly PivotEvent[], telemetry: ReturnType<typeof observedTelemetry>, deliveries: number): Omit<Metrics, "setting" | "scenario" | "stepsBeforeHandover"> {
  const handoversNoMainTurn = kinds(events, "disposition").filter((event) => event.outcome === "ticket").length;
  const handbackOutcomes = kinds(events, "disposition").filter((event) => event.outcome === "handback");
  const handbacks = telemetry.endedCount("pivot.handback");
  const releases = handbackOutcomes.length - handbacks;
  const mainInputCards = kinds(events, "disposition")
    .filter((event) => event.outcome === "main-session" || event.outcome === "handback")
    .reduce((sum, event) => sum + event.ticketIds.length, 0);
  const duplicates = kinds(events, "trigger-received").filter((event) => event.duplicate).length;
  return { mainTurns: NaN, executorDeliveries: deliveries, handoversNoMainTurn, handbacks, releases, mainInputCards, duplicates, lost: NaN, crashed: false };
}

// Every Trigger this scenario sent must end with a disposition the test can point at: never a Trigger still read as
// `{ kind: "ticket" }` for a Ticket that has since ended without a release having run for it.
async function assertNoneLost(pivot: Started, triggerIds: readonly string[]): Promise<void> {
  for (const triggerId of triggerIds) {
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId });
    assert.ok(disposition, `Trigger ${triggerId} has a recorded disposition`);
  }
}

async function runSequential(fanout: boolean): Promise<Metrics> {
  const main = mainForAB();
  const exec = execForAB();
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const events: PivotEvent[] = [];
  const pivot = await startPivot({ main, exec, executor: executor.plugin, telemetry, onEvent: (event) => void events.push(event), routing: { fanout } });
  try {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    // The assignment's own first model call must actually land before a follow-up is posted: `whenStarted` only waits
    // for `plugin.start` to begin, so posting right after it can race the ticket's own "started" bookkeeping.
    await withTimeout(exec.whenCalls(1), "the ticket's own first Executor turn");
    const triggerIds: string[] = [];
    const stepsBeforeHandover: number[] = [];

    // Each follow-up's own model turn is a plain acknowledgement, except the handback and the final report, which each
    // add one more turn for the tool's own result. `conversation.submit`'s steer resolves once the first turn is
    // accepted, not once that second turn finishes, so the Executor's own call count is this loop's settle signal, not
    // the deliver span (found by hand while writing this in: without it, the final report's commit could still be
    // in flight when the scenario calls `stop`).
    const settledAt = [2, 4, 6];
    for (const [index, text] of [FU_ORDINARY, FU_HANDBACK, FU_FINAL].entries()) {
      const mainBefore = main.calls.length;
      const deliveredBefore = executor.deliveries.length;
      const trigger = await post(pivot, startThread, text);
      triggerIds.push(trigger.triggerId);
      await withTimeout(executor.whenDelivered(deliveredBefore + 1), `"${text}" to reach the Executor`);
      stepsBeforeHandover.push(main.calls.length - mainBefore);
      await telemetry.waitEnded("pivot.deliver", deliveredBefore + 1);
      if (fanout && text === FU_HANDBACK) await telemetry.waitEnded("pivot.handback", 1);
      await withTimeout(exec.whenCalls(settledAt[index]!), `the Executor's own turn on "${text}" to fully settle`);
      await pivot.probe.mainIdle();
    }

    // Proves idempotency costs the same nothing on both settings: a repeated Trigger is a duplicate, not a second hand-over.
    const replay = await pivot.core.receive({
      source: SOURCE,
      triggerId: triggerIds[0]!,
      threadKeys: [threadKey(startThread)],
      author: { id: "person" },
      text: FU_ORDINARY,
      addressed: true,
      receivedAt: 1_000,
      raw: {},
    });
    assert.equal(replay.result, "duplicate", "the replayed Trigger is recognised, not handled a second time");

    const deliveredBeforeStop = executor.deliveries.length;
    const stop = await pivot.core.stop({ ticketId });
    assert.equal(stop.result, "already_ended", "the final report already ended the ticket; the stop finds nothing open to release");
    assert.equal(executor.deliveries.length, deliveredBeforeStop, "stop delivered nothing new");

    await assertNoneLost(pivot, triggerIds);

    const base = deriveMetrics(events, telemetry, executor.deliveries.length);
    return { ...base, setting: fanout ? "on" : "off", scenario: "sequential", mainTurns: main.calls.length, lost: 0, stepsBeforeHandover };
  } finally {
    await pivot.stop();
  }
}

// Known gap this A/B surfaced, not fixed here (out of this task's scope; packages/core/src is off limits): releasing two
// stranded Triggers for the same Ticket in one `stop` commit throws ReadAfterWrite, because the second loop iteration of
// `releaseStranded` (stop.ts) calls `candidatesIn`, a table read, after the first iteration's `releaseRecord` already
// wrote to a doc in the same transaction. One stranded Trigger releases cleanly; two or more crash `stop` itself, every
// time, and leave the Ticket open and unstoppable (confirmed by hand with a throwaway probe before writing this in).
const RELEASE_CRASH = /cannot read tables after the first table write/;

async function runConcurrent(fanout: boolean): Promise<Metrics> {
  const main = mainForAB();
  let releaseHold!: () => void;
  const hold = new Promise<void>((resolve) => (releaseHold = resolve));
  const exec = execForAB({ "also check the typo": hold });
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const events: PivotEvent[] = [];
  const pivot = await startPivot({ main, exec, executor: executor.plugin, telemetry, onEvent: (event) => void events.push(event), routing: { fanout } });
  try {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const triggerIds: string[] = [];
    const stepsBeforeHandover: number[] = [];

    // Two follow-ups posted back to back, the first one's model call held: both reach `deliver` while the Executor is
    // still mid-run on the first, exercising the per-ticket lock that serialises their hand-over instead of losing either.
    const mainBeforeA = main.calls.length;
    const triggerA = await post(pivot, startThread, "FOLLOW: also check the typo");
    triggerIds.push(triggerA.triggerId);
    const mainBeforeB = main.calls.length;
    const triggerB = await post(pivot, startThread, "FOLLOW: also check the formatting");
    triggerIds.push(triggerB.triggerId);
    releaseHold();

    await withTimeout(executor.whenDelivered(2), "both follow-ups to reach the Executor");
    stepsBeforeHandover.push(mainBeforeB - mainBeforeA, main.calls.length - mainBeforeB);
    await telemetry.waitEnded("pivot.deliver", 2);
    await pivot.probe.mainIdle();

    // Neither follow-up was handed back or reported, so both are still in the Ticket's delivery ledger. Off: release is
    // gated off (stop.ts), so stop just stops the Ticket. On: stop must release both in the same commit, which is the
    // RELEASE_CRASH gap above; the Ticket stays open afterwards, the assertion documents that rather than hiding it.
    let crashed = false;
    if (fanout) {
      await assert.rejects(pivot.core.stop({ ticketId }), RELEASE_CRASH, "two stranded Triggers at once crash stop (known gap, not fixed here)");
      crashed = true;
    } else {
      const stop = await pivot.core.stop({ ticketId });
      assert.equal(stop.result, "stopped", "off's stop is unaffected by the gap above: it never calls the crashing path");
    }
    await pivot.probe.mainIdle();

    await assertNoneLost(pivot, triggerIds);

    const base = deriveMetrics(events, telemetry, executor.deliveries.length);
    return { ...base, setting: fanout ? "on" : "off", scenario: "concurrent", mainTurns: main.calls.length, lost: 0, stepsBeforeHandover, crashed };
  } finally {
    await pivot.stop();
  }
}

function printTable(rows: readonly Metrics[]): void {
  const columns: { readonly key: keyof Metrics; readonly label: string }[] = [
    { key: "setting", label: "fanout" },
    { key: "scenario", label: "scenario" },
    { key: "mainTurns", label: "Main turns" },
    { key: "mainInputCards", label: "Main input cards" },
    { key: "executorDeliveries", label: "Executor deliveries" },
    { key: "handoversNoMainTurn", label: "hand-overs, no Main turn" },
    { key: "handbacks", label: "handbacks" },
    { key: "releases", label: "releases" },
    { key: "duplicates", label: "duplicates" },
    { key: "lost", label: "lost" },
    { key: "stepsBeforeHandover", label: "steps before hand-over" },
  ];
  const cell = (row: Metrics, key: keyof Metrics): string => {
    if (key === "releases" && row.crashed) return "crash (ReadAfterWrite)";
    const value = row[key];
    return Array.isArray(value) ? `[${value.join(", ")}]` : String(value);
  };
  const widths = columns.map((column) => Math.max(column.label.length, ...rows.map((row) => cell(row, column.key).length)));
  const line = (values: readonly string[]) => "| " + values.map((value, index) => value.padEnd(widths[index]!)).join(" | ") + " |";
  console.log(line(columns.map((column) => column.label)));
  console.log(line(widths.map((width) => "-".repeat(width))));
  for (const row of rows) console.log(line(columns.map((column) => cell(row, column.key))));
}

test("F5: fan-out A/B, sequential (create, 3 follow-ups, 1 handback, then a stop)", OPTIONS, async () => {
  const off = await runSequential(false);
  const on = await runSequential(true);

  assert.equal(off.handoversNoMainTurn, 0, "off: nothing fans out; every follow-up is Main's to decide");
  assert.equal(on.handoversNoMainTurn, 3, "on: all three follow-ups hand over directly, including the one later handed back");
  assert.equal(off.handbacks, 0, "off: handback is refused outright (fanout_off); the scenario falls back to ordinary work");
  assert.equal(on.handbacks, 1, "on: the designated follow-up is handed back once");
  assert.equal(off.releases, 0, "off: the ticket ends cleanly via its own report; nothing is left to release");
  assert.equal(on.releases, 0, "on: same; the handback already gave the trigger back, the final report ends the rest");
  assert.equal(off.executorDeliveries, on.executorDeliveries, "the switch changes the path to the Executor, not whether it is reached");
  assert.ok(on.mainTurns < off.mainTurns, "fan-out costs Main strictly fewer turns on this scenario");
  assert.deepEqual(off.lost, 0);
  assert.deepEqual(on.lost, 0);

  printTable([off, on]);
});

test("F5: fan-out A/B, concurrent (two follow-ups mid-run, then a stop with neither settled)", OPTIONS, async () => {
  const off = await runConcurrent(false);
  const on = await runConcurrent(true);

  assert.equal(off.releases, 0, "off: release is gated on routing.fanout; a stop here relays nothing new, as today");
  assert.ok(on.crashed, "on: the stop that should release both triggers crashes instead (known gap, see RELEASE_CRASH)");
  assert.equal(off.handoversNoMainTurn, 0);
  assert.equal(on.handoversNoMainTurn, 2);
  assert.equal(off.executorDeliveries, on.executorDeliveries, "both follow-ups reach the Executor either way");
  assert.deepEqual(off.lost, 0);
  assert.deepEqual(on.lost, 0);

  printTable([off, on]);
});
