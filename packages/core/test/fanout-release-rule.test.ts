// The three counterexamples `verification/fanout/FanOutRelease.tla` found against the release rule the code had before
// this file existed (`./run.sh trace release-current-f4e`, `release-current-stop`, `release-current-handback`): one
// class, three sites, each one a Trigger that ends in both places or in none. Each test here is that trace replayed on
// the real core, and each one failed before the write-once `TriggerDoc.reported` fact the model proved closes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { CoreError } from "../src/errors.ts";
import type { PivotEvent } from "../src/index.ts";
import { triggerKeyOf } from "../src/ids.ts";
import { call, ctx, deferred, observedTelemetry, say, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { FOLLOW_MARKER, FOLLOW_TEXT, mainForFollowUps, newTicket, periodsSettled, post, reopenUntilFaulted } from "./follow-kit.ts";
import { crashAt, fell, profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";
import { FAULT_LIMIT, gatedExec, holdAt, RESULT1, RESULT2 } from "./stop-kit.ts";

const handbacksOf = (events: readonly PivotEvent[], triggerId: string): PivotEvent[] =>
  events.filter((event) => event.kind === "disposition" && event.outcome === "handback" && event.triggerId === triggerId);

// F4e, the 14-step trace. A hand-over that lands on `deliver`'s resumed branch leaves its `pending` key with no ledger
// entry, so the settle that completes the Resume period prunes nothing. A later, unrelated period of the same Ticket
// faults, and the boot's `releaseFaultedTriggers` finds that key, sees a Trigger still ticket-owned with no handback,
// and sends a message the Executor already reported on to the Main Session: both places.
test(
  "F4e-reported-not-released: a Trigger a Resume period already reported on survives a later period's fault without being released to Main",
  TEST_OPTIONS,
  async () => {
    const events: PivotEvent[] = [];
    const main = mainForFollowUps();
    const execHold = deferred();
    const exec = gatedExec({ gates: { 0: execHold.promise } });
    const executor = profileExecutor({ submit: true });
    const base = new MemoryStorage();
    let messenger = createFakeMessenger();
    // Paused right after the fan-out routing commit lands, before `deliver` is called: the window that sends the
    // hand-over down the resumed branch once the Ticket's own period has ended in the meantime.
    const route = holdAt("receive.after-fanout-commit");
    // Period 1 (hit 1) and the Resume that answers T1 (hit 2) seal untouched; the third period is the one this test
    // crashes into the restart-limit fault.
    const crash = crashAt("settle.before-seal", 3);
    const telemetry = observedTelemetry();
    const first = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger,
      storage: crash.wrap(base),
      testHooks: {
        async failpoint(name, hit) {
          await route.check(name, hit);
          await crash.hooks.failpoint?.(name, hit);
        },
      },
      restartLimit: FAULT_LIMIT,
      telemetry,
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });

    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the first run, held at the gate");

    const t1Promise = post(first, startThread, FOLLOW_TEXT);
    await withTimeout(route.reached, "the fan-out routing commit to land, before deliver runs");

    execHold.resolve();
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "period 1 to end and seal before deliver ever runs");
    route.release();
    const t1 = await withTimeout(t1Promise, "T1's hand-over to finish, now on the resumed branch");

    const periodsAfterDeliver = await first.probe.periods(ticketId);
    assert.equal(periodsAfterDeliver.length, 2, "deliver started a second period: the resumed branch, not a live delivery");
    assert.equal(periodsAfterDeliver.at(-1)?.reason, "resume", "period 2 carries T1 in TicketInput.resume, so no ledger entry and no prune at its seal");

    await telemetry.waitFor(periodsSettled(first, ticketId, 2), "period 2 to report on T1 and seal");
    const periodsAfterResume = await first.probe.periods(ticketId);
    assert.equal(periodsAfterResume.at(-1)?.status, "completed", "period 2 ended on its own Report: the run that was handed T1 reported");
    assert.ok(
      exec.calls.some((entry) => entry.text.includes(FOLLOW_TEXT)),
      "the Resume's own turn carried T1's text to the Executor, so the Report that ended it covers T1",
    );

    // A later, unrelated period: Main's own FOLLOW: card resumes the completed Ticket with T2, and that period is the
    // one that faults with no Report of its own.
    await post(first, startThread, "FOLLOW: are you still there");
    await withTimeout(executor.whenStarted(3), "the third period to start on X");
    await fell(first, crash);
    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });

    const final = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });
    try {
      const periods = await final.probe.periods(ticketId);
      assert.deepEqual(
        periods.map((period) => period.status),
        ["completed", "completed", "faulted"],
        "periods 1 and 2 completed; only the third, unrelated period faulted",
      );

      const disposition = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(
        disposition,
        { kind: "ticket", ticketId },
        "T1 stays where it was answered: the faulted period's release reads T1's own record, sees the period that held it reported, and leaves it alone",
      );
      assert.equal(handbacksOf(events, t1.triggerId).length, 0, "T1 was never handed back to Main: a message the Executor answered is not relayed a second time");

      await assert.rejects(
        final.core.createTicket({ source: SOURCE, triggerId: t1.triggerId, brief: "pick T1 back up as new work" }),
        (error: unknown) => error instanceof CoreError && error.code === "trigger_owned",
        "T1 is still the Ticket's, so Main cannot start new work from it",
      );
    } finally {
      await final.stop();
    }
  },
);

// `release-current-stop`, the 5-step trace and F4e's mirror image. The same resumed-branch hand-over, stopped instead
// of faulted: `stop`'s stranded sweep walked only the period's own delivery ledger, and a Trigger that lives in the
// `pending` index alone is not in it, so the stop ended the Ticket and left the Trigger nowhere.
test(
  "F4e-stop-index: a stop releases the Trigger its period carries in TicketInput.resume, which only the pending index names",
  TEST_OPTIONS,
  async () => {
    const events: PivotEvent[] = [];
    const main = mainForFollowUps();
    const execHold = deferred();
    // The first brief reports and ends period 1; the Resume that carries T1 never reports, so the stop below finds an
    // open period whose ledger is empty and whose only record of T1 is the index.
    const exec = gatedExec({
      gates: { 0: execHold.promise },
      plan: (last) =>
        last.role === "toolResult"
          ? say("finished")
          : last.text.includes(FOLLOW_MARKER)
            ? say("working on the follow-up")
            : call("report", { state: "ready", text: RESULT1, evidence: "checked the first brief" }),
    });
    const executor = profileExecutor({ submit: true });
    const route = holdAt("receive.after-fanout-commit");
    const telemetry = observedTelemetry();
    const pivot = await startPivot({
      main,
      exec,
      executor: executor.extension,
      telemetry,
      testHooks: { failpoint: (name, hit) => route.check(name, hit) },
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });
    try {
      const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
      await withTimeout(exec.whenCalls(1), "the first run, held at the gate");

      const t1Promise = post(pivot, startThread, FOLLOW_TEXT);
      await withTimeout(route.reached, "the fan-out routing commit to land, before deliver runs");
      execHold.resolve();
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "period 1 to end and seal before deliver ever runs");
      route.release();
      const t1 = await withTimeout(t1Promise, "T1's hand-over to finish, now on the resumed branch");

      const periods = await pivot.probe.periods(ticketId);
      assert.equal(periods.at(-1)?.reason, "resume", "T1 is baked into period 2's own input, not its delivery ledger");
      assert.equal(executor.deliveries.length, 0, "nothing ever reached the delivery ledger stop's sweep used to read");
      await withTimeout(executor.whenStarted(2), "the Resume to start with T1's text");

      const stop = await pivot.core.stop({ ticketId });
      assert.equal(stop.result, "stopped", "the stop itself lands");

      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.equal(
        disposition?.kind,
        "main-session",
        "a stopped Ticket holds nothing: T1 goes back to Main, found through the index because no ledger entry ever named it",
      );
      assert.equal(handbacksOf(events, t1.triggerId).length, 1, "released exactly once, with the stop's own reason");
      assert.equal((await pivot.probe.periods(ticketId)).at(-1)?.status, "stopped", "the Ticket converges to stopped");
    } finally {
      await pivot.stop();
    }
  },
);

// `release-current-handback`, the 7-step trace. An Executor can still see a follow-up an earlier period of its Ticket
// reported on, and `handback` took its own reading of the records (a delivery entry with no handback) as permission to
// relay it to Main a second time.
test(
  "F4e-handback-reported: handback refuses a Trigger an earlier period already reported on",
  TEST_OPTIONS,
  async () => {
    const events: PivotEvent[] = [];
    const main = mainForFollowUps();
    const exec = gatedExec({
      plan: (last) =>
        last.role === "toolResult"
          ? say("finished")
          : last.text.includes(FOLLOW_MARKER)
            ? call("report", { state: "ready", text: RESULT2, evidence: "checked the follow-up" })
            : say("looking into it"),
    });
    const executor = profileExecutor({ submit: true });
    const telemetry = observedTelemetry();
    const pivot = await startPivot({
      main,
      exec,
      executor: executor.extension,
      telemetry,
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });
    try {
      const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
      await withTimeout(exec.whenReturned(1), "the ack turn, so T1 lands mid-period");

      const t1 = await post(pivot, startThread, FOLLOW_TEXT);
      await withTimeout(executor.whenDelivered(1), "T1 to reach the Executor through the ledger");
      await withTimeout(exec.whenReturned(2), "the Report turn that answers T1 and ends the period");
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the period to end and seal");

      const mainCallsBefore = main.calls.length;
      await assert.rejects(
        pivot.core.handback({ ticketId, source: SOURCE, triggerId: t1.triggerId, reason: "on second thoughts this is not mine" }),
        (error: unknown) => error instanceof CoreError && error.code === "trigger_reported",
        "the period that held T1 ended on its own Report, so there is nothing left to hand back",
      );

      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(disposition, { kind: "ticket", ticketId }, "the refused handback changed nothing in T1's record");
      assert.equal(main.calls.length, mainCallsBefore, "nothing new reached the Main Session");
      assert.equal(handbacksOf(events, t1.triggerId).length, 0, "no handback event for a Trigger that was already reported on");
    } finally {
      await pivot.stop();
    }
  },
);

// F4f, `./run.sh trace release-current-f4f`. The fourth site of the same class and the first one the model could not
// see: `retry({executor})` ends the open period with a synthetic `dropped` result of its own, and the settle treats
// any result as the completing seal, so a follow-up that period never reported on was marked `reported`. Nobody may
// release it after that, the new Executor never hears of it, and the person waits for ever.
test(
  "F4f-switch-release: a retry that switches Executor releases the follow-up its dropped period never reported on",
  TEST_OPTIONS,
  async () => {
    const events: PivotEvent[] = [];
    const main = mainForFollowUps();
    // The first brief ends in a `failed` Report, which is what lets a switch happen at all; the follow-up that arrives
    // afterwards is acknowledged and never reported on, so the period holds it when the switch ends it.
    const exec = gatedExec({
      plan: (last) =>
        last.role === "toolResult"
          ? say("finished")
          : last.text.includes(FOLLOW_MARKER)
            ? say("looking at the follow-up")
            : call("report", { state: "failed", text: "alpha could not finish it" }),
    });
    const executor = profileExecutor({ submit: true });
    const beta = createFakeExecutor({ name: "beta-executor", description: "The Executor the retry switches to." });
    const telemetry = observedTelemetry();
    const pivot = await startPivot({
      main,
      exec,
      executor: executor.extension,
      executors: { beta },
      telemetry,
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });
    try {
      const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
      await withTimeout(exec.whenCalls(2), "the failed Report to land, which is what makes a switch possible");

      const t1 = await post(pivot, startThread, FOLLOW_TEXT);
      await withTimeout(executor.whenDelivered(1), "the follow-up to reach the first Executor through the live ledger");
      await telemetry.waitEnded("pivot.deliver");
      await withTimeout(pivot.probe.mainIdle(), "Main to finish with the failed Report, so the next call it gets is the switch's own");
      const callsBefore = main.calls.length;

      assert.deepEqual(await pivot.core.retry({ ticketId, executor: "beta" }), { result: "retried", ticketId, assignment: 2 });
      await withTimeout(main.whenCalls(callsBefore + 1), "the follow-up the dropped period never answered to reach Main");
      assert.ok(main.calls[callsBefore]!.text.includes(FOLLOW_TEXT), "the relay carries the follow-up's own text");

      assert.deepEqual(
        beta.started.map((assignment) => assignment.ticketId),
        [ticketId],
        "the switch did happen: the new period runs on beta",
      );
      assert.deepEqual(beta.delivered, [], "beta starts from the brief alone, as a switch always has: no input of the old period carries over");

      const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.equal(
        disposition?.kind,
        "main-session",
        "the period was ended by the switch, not by a Report of its own, so the follow-up it held goes back to Main to be decided again",
      );
      assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId), "with the Ticket, now on beta, as a candidate");
      assert.equal(handbacksOf(events, t1.triggerId).length, 1, "released exactly once");
      assert.equal(main.calls.length, callsBefore + 1, "one relay, no duplicate");

      await assert.rejects(
        pivot.core.handback({ ticketId, source: SOURCE, triggerId: t1.triggerId, reason: "not this ticket's work after all" }),
        (error: unknown) => error instanceof CoreError && error.code === "already_handed_back",
        "the switch's own release is what the record says happened, not a Report that never existed",
      );
    } finally {
      await pivot.stop();
    }
  },
);

// F4g, `./run.sh trace release-current-f4g`. The fifth site, and the second one the model could not see: a period
// whose Report is recorded in `TicketStateDoc.result` can still fault before the settle's own seal commit ever runs
// (killed at `settle.before-seal` until the restart limit). No seal means no `reported` fact, so the next boot's
// `releaseFaultedTriggers` reads a Trigger that is still ticket-owned with no handback and relays a message the
// Executor already answered to the Main Session. Both places.
test(
  "F4g-reported-fault: a Trigger the period's own Report answered is not relayed to Main when the seal itself faults",
  TEST_OPTIONS,
  async () => {
    const events: PivotEvent[] = [];
    const main = mainForFollowUps();
    const execHold = deferred();
    // The first turn is held at the gate and says nothing ending, so T1 lands mid-period; the turn T1 steers is the
    // one that reports, which is what makes the Report cover T1.
    const exec = gatedExec({
      gates: { 0: execHold.promise },
      plan: (last) =>
        last.role === "toolResult"
          ? say("finished")
          : last.text.includes(FOLLOW_MARKER)
            ? call("report", { state: "ready", text: RESULT2, evidence: "checked the follow-up" })
            : say("looking into it"),
    });
    const executor = profileExecutor({ submit: true });
    const base = new MemoryStorage();
    let messenger = createFakeMessenger();
    const crash = crashAt("settle.before-seal");
    const telemetry = observedTelemetry();
    const first = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger,
      storage: crash.wrap(base),
      testHooks: crash.hooks,
      restartLimit: FAULT_LIMIT,
      telemetry,
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });

    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the first run, held at the gate");

    const t1 = await post(first, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "T1 to reach the open period through its live delivery ledger");
    await telemetry.waitEnded("pivot.deliver");

    const tasks = await base.scanTasks({ kind: "pivot.ticket" }, 20, undefined, ctx);
    const period = tasks.items[0]!.id;
    const ledgerRecord = await base.findDocument({ kind: "pivot.ticket-state", scope: { kind: "task", taskId: period } }, "current", ctx);
    const ledger = ledgerRecord && (await base.document(ledgerRecord.id, "current", ctx));
    assert.deepEqual(
      ((ledger?.value.deliveries ?? []) as { key: string }[]).map((entry) => entry.key),
      [`trigger:${triggerKeyOf(SOURCE, t1.triggerId)}`],
      "while the period is open its ledger names T1: this is what the seal would have marked reported",
    );

    // The settle is the only path to this failpoint, so reaching it proves the Report landed and ended the period.
    execHold.resolve();
    await fell(first, crash);
    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });

    assert.ok(
      exec.calls.some((entry) => entry.role !== "toolResult" && entry.text.includes(FOLLOW_TEXT)),
      "the turn that reported carried T1's text, so the Report that ended the period covers T1",
    );
    assert.ok(
      main.calls.some((entry) => entry.text.includes(RESULT2)),
      "the Main Session already has the answer: the Report reached it before the seal ever faulted",
    );

    const final = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });
    try {
      const periods = await final.probe.periods(ticketId);
      assert.deepEqual(
        periods.map((period) => period.status),
        ["faulted"],
        "the one period faulted: its Report is recorded, its seal never committed",
      );

      // What a faulted end leaves behind: nothing of the period's own state. Durable retires a task-scoped document
      // in the commit that ends its task, a fault included, so neither the recorded result nor the ledger above can
      // be read at recovery time; the Trigger's own session-scoped record is the only one that can carry the fact.
      const alive = await base.scanDocuments({ scope: { kind: "task", taskId: period }, at: "current" }, 20, undefined, ctx);
      assert.deepEqual(alive.items, [], "the faulted period's result and delivery ledger are retired with its task");

      const disposition = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(
        disposition,
        { kind: "ticket", ticketId },
        "T1 stays where it was answered: a fault after the Report is not a period that held it without reporting",
      );
      assert.equal(handbacksOf(events, t1.triggerId).length, 0, "T1 was never relayed a second time");
    } finally {
      await final.stop();
    }
  },
);
