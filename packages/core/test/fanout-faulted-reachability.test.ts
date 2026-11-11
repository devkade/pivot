import assert from "node:assert/strict";
import { test } from "node:test";
import { commitWrites } from "@earendil-works/pi-durable/testing";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { threadKey } from "@pivot/extension-api";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { CoreError } from "../src/errors.ts";
import type { PivotEvent } from "../src/index.ts";
import { call, ctx, deferred, observedTelemetry, say, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { FAULT_APOLOGY, FOLLOW_MARKER, FOLLOW_TEXT, mainForFollowUps, newTicket, periodsSettled, post, reopenUntilFaulted } from "./follow-kit.ts";
import { crashAt, fell, profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";
import { FAULT_LIMIT, gatedExec, holdAt, RESULT2 } from "./stop-kit.ts";

// F3b, as F4g left it: with routing.fanout on, a Ticket that faults must not lose the Trigger fan-out handed it, and
// must not give back one a run of its own already reported on. Both tests below drive the same fault (killed
// repeatedly at settle.before-seal until the restart limit gives up on the period, exactly how every other "faulted"
// test in this suite produces that status: grep crashAt("settle..." in this directory), with T1 delivered to the open
// period before it ends. A period only ever reaches that seal once its Report is recorded, so in both tests the run
// ended on its own Report, and the commit that recorded it wrote the terminal fact about everything the run was
// handed (report.ts, F4g). They differ only in whether the Executor's gated model call had already captured T1's text
// when it ran (readyPlan's `last` is captured at call time, before the gate is awaited: stop-kit.ts's gatedExec), and
// the outcome is the same either way, because no record can tell those two apart: `deliveries[].answers` holds the
// question ids a delivery closed, not evidence an Executor dealt with that Trigger. F3b-release-kill below is the
// other half: a period cut off before it can report at all still releases what it held.

test(
  "F4g-unconsumed: X reports and then faults with T1 still unread; T1 stays the Ticket's, and a later Resume for a new Trigger still carries only its own text",
  TEST_OPTIONS,
  async () => {
    const events: PivotEvent[] = [];
    const main = mainForFollowUps();
    const hold = deferred();
    const exec = gatedExec({ gates: { 0: hold.promise } }); // readyPlan by default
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
    // The gated call 0 has already started and captured its `last` (gatedExec reads `last` before awaiting the gate),
    // so whatever we deliver next cannot be in that captured context.
    await withTimeout(exec.whenCalls(1), "the first run, held at the gate");

    const t1 = await post(first, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "T1 to land in X's deliveries ledger");
    await telemetry.waitEnded("pivot.deliver");

    const dispositionBefore = await first.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
    assert.deepEqual(dispositionBefore, { kind: "ticket", ticketId }, "(a, before the fault) fan-out handed T1 straight to X");

    hold.resolve();
    await fell(first, crash);
    assert.equal(exec.calls[0]!.text.includes(FOLLOW_MARKER), false, "the held call's context predates T1: it never read T1's text");

    // reopenUntilFaulted's own internal reopens never pass `routing.fanout`, so they only drive the restart loop to
    // the point Durable gives up on the period; the release itself first runs on `final` below.
    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });
    const apologies = messenger.posts(threadKey(startThread)).filter((entry) => entry.text === FAULT_APOLOGY);
    assert.equal(apologies.length, 1, "(d) Main was told about the fault exactly once, in X's own thread");

    const finalTelemetry = observedTelemetry();
    const final = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      telemetry: finalTelemetry,
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });
    try {
      const periods = await final.probe.periods(ticketId);
      assert.equal(periods.at(-1)?.status, "faulted", "X's only period ended faulted: its Report was recorded, its seal never committed");

      // (a) Recovery's faulted-period pass (noticeFaulted -> releaseFaultedTriggers) already ran inside the
      // `startPivot` above and found T1's key in the session-scoped index, which is all that survives the fault. It
      // refused it: T1's own record says a run that was handed it ended on its own Report (F4g).
      const dispositionAfter = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(
        dispositionAfter,
        { kind: "ticket", ticketId },
        "(a) T1 stays where the Report left it; the fault is about the seal, not about what the run answered",
      );

      const deliveriesBeforeT2 = executor.deliveries.length;
      const startsBeforeT2 = executor.starts.length;
      const callsBeforeT2 = exec.calls.length;

      // X is a faulted candidate, not fan-out's sole live subscriber (candidates.ts's cardOf gives a terminal-faulted
      // period its own `stage: "faulted"`, not the "open" stageOf() gives an in-flight one, so fanoutOwnerOf's
      // open-stage filter excludes it): T2 falls back to Main, which decides to resume X with its own FOLLOW: card.
      // This is unaffected by T1's release: T2 is its own Trigger, routed from its own fresh candidate scan.
      const t2 = await post(final, startThread, `FOLLOW: are you still there`);
      await withTimeout(executor.whenStarted(startsBeforeT2 + 1), "(e) Main's FOLLOW: delivery to start a Resume on X");
      await withTimeout(exec.whenCalls(callsBeforeT2 + 1), "(e) the Resume's own turn to reach the Executor's model");

      const periodsAfterT2 = await final.probe.periods(ticketId);
      assert.equal(periodsAfterT2.length, 2, "(e) a second period opened: a Resume did start");
      assert.equal(periodsAfterT2.at(-1)?.reason, "resume", "the new period is a Resume, not a retry or a fresh start");

      const resumeCalls = exec.calls.slice(callsBeforeT2);
      assert.ok(resumeCalls.length > 0, "the Resume's own turn reached the Executor's model");
      assert.ok(
        resumeCalls.every((entry) => !entry.text.includes(FOLLOW_TEXT)),
        "(e) T1's text never reached the Executor through the Resume: the faulted period's inputs do not cross into a new one",
      );
      assert.ok(
        resumeCalls.some((entry) => entry.text.includes("are you still there")),
        "the Resume carried T2's own text, not T1's",
      );

      assert.equal(executor.deliveries.length, deliveriesBeforeT2, "(e) nothing new was delivered through the ledger: T1's single old entry is the only one that ever existed");
      assert.equal(executor.deliveries.filter((entry) => entry.input.includes(FOLLOW_TEXT)).length, 1, "T1's content was delivered exactly once, before the fault, and never again");

      const t2Disposition = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t2.triggerId });
      assert.deepEqual(
        t2Disposition,
        { kind: "main-session", candidates: [ticketId], started: [], delivered: [ticketId] },
        "T2 went through Main, which resumed X by name; it was never fan-out's to auto-route (X is not the thread's open-stage subscriber once faulted)",
      );

      const dispositionFinal = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(dispositionFinal, dispositionAfter, "T1's own record is untouched by the Resume T2 started");

      // (b) create_ticket for T1 is called last, deliberately: it opens a new thread and starts a second Executor, so
      // doing it earlier would pollute the call and delivery counts the Resume assertions above depend on.
      await assert.rejects(
        final.core.createTicket({ source: SOURCE, triggerId: t1.triggerId, brief: "pick T1 back up as new work" }),
        (error: unknown) => error instanceof CoreError && error.code === "trigger_owned",
        "(b) T1 is still the Ticket's, so Main cannot start new work from it",
      );
    } finally {
      await final.stop();
    }

    // Released exactly once even though Recovery runs again: a fresh boot re-reads the faulted period and finds the
    // session-scoped index already pruned, so releaseFaultedTriggers is a no-op the second time.
    const againTelemetry = observedTelemetry();
    const again = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      telemetry: againTelemetry,
      routing: { fanout: true },
      onEvent: (event) => void events.push(event),
    });
    try {
      const dispositionAgain = await again.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(dispositionAgain, { kind: "ticket", ticketId }, "a third open changes nothing: the rule reads the same record and refuses the same key");
      const releases = events.filter(
        (event): event is Extract<PivotEvent, { kind: "disposition" }> =>
          event.kind === "disposition" && event.outcome === "handback" && event.triggerId === t1.triggerId,
      );
      assert.equal(releases.length, 0, "T1 was never relayed to Main across three opens: the Executor's own Report already covered it");
    } finally {
      await again.stop();
    }
  },
);

test(
  "F4g-consumed (control): the Executor reads T1 before X reports and faults the same way; the outcome is identical, so consumption is not what the records read",
  TEST_OPTIONS,
  async () => {
    const main = mainForFollowUps();
    const ACK = "looking into it";
    // Call 0 (the original brief, no FOLLOW_MARKER yet) only acknowledges, so the live run goes idle without a report.
    // Call 1 fires fresh once T1 is delivered to the idle conversation, so its captured `last` genuinely includes T1.
    const exec = gatedExec({
      plan: (last) =>
        last.role === "toolResult"
          ? say("finished")
          : last.text.includes(FOLLOW_MARKER)
            ? call("report", { state: "ready", text: RESULT2, evidence: "checked the follow-up" })
            : say(ACK),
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
    });

    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
    await withTimeout(exec.whenReturned(1), "the original brief's first turn to finish (an ack, not a report)");

    const t1 = await post(first, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "T1 to land in X's deliveries ledger");
    await telemetry.waitEnded("pivot.deliver");
    await withTimeout(exec.whenReturned(2), "the Executor's own next turn, triggered by T1's delivery");

    assert.ok(exec.calls[1]!.text.includes(FOLLOW_MARKER), "(control) the Executor's second turn read T1's delivered text, unlike the unconsumed test");

    await fell(first, crash);
    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });

    const finalTelemetry = observedTelemetry();
    const final = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      telemetry: finalTelemetry,
      routing: { fanout: true },
    });
    try {
      const periods = await final.probe.periods(ticketId);
      assert.equal(periods.at(-1)?.status, "faulted", "(control) X still faults: reading T1 did not save the period, because the seal never ran");

      const dispositionAfter = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(
        dispositionAfter,
        { kind: "ticket", ticketId },
        "(control) same as the unconsumed case: T1 stays the Ticket's, and here the Report genuinely did cover it",
      );

      const startsBeforeT2 = executor.starts.length;
      const callsBeforeT2 = exec.calls.length;
      await post(final, startThread, `FOLLOW: are you still there`);
      await withTimeout(executor.whenStarted(startsBeforeT2 + 1), "(control) a Resume starts on X here too");

      const resumeCalls = exec.calls.slice(callsBeforeT2);
      assert.ok(
        resumeCalls.every((entry) => !entry.text.includes(FOLLOW_TEXT)),
        "(control) T1's text still never reaches the Resume, even though the Executor had already read it once: the ledger that would have carried it forward was retired with the faulted period, not T1's absence from any turn",
      );

      // create_ticket last, for the same reason as the unconsumed test: it starts a second Executor and must not
      // pollute the Resume call counts asserted above.
      await assert.rejects(
        final.core.createTicket({ source: SOURCE, triggerId: t1.triggerId, brief: "pick T1 back up as new work" }),
        (error: unknown) => error instanceof CoreError && error.code === "trigger_owned",
        "(control) T1 is the Ticket's here too",
      );
    } finally {
      await final.stop();
    }
  },
);

test(
  "F3b-release-kill: a crash right after Recovery's faulted-period release lands still gets Main the Trigger, once, after reopen",
  TEST_OPTIONS,
  async () => {
    const main = mainForFollowUps();
    const exec = gatedExec({});
    const executor = profileExecutor({ submit: true });
    const base = new MemoryStorage();
    let messenger = createFakeMessenger();
    // The one way a period is cut off before it can report: held in its start phase, which never commits, so no
    // result is ever recorded and the Report's own commit never writes the terminal fact (F4g). Every other fault in
    // this suite goes through the seal, which a period only reaches once its Report is already recorded.
    const hold = holdAt("ticket.before-start-commit");
    const crash = crashAt("deliver.after-commit");
    const telemetry = observedTelemetry();
    const first = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger,
      storage: crash.wrap(base),
      testHooks: {
        async failpoint(name, hit) {
          await hold.check(name, hit);
          await crash.hooks.failpoint?.(name, hit);
        },
      },
      restartLimit: FAULT_LIMIT,
      telemetry,
      routing: { fanout: true },
    });
    const brief = await messenger.emit({ text: "start work", addressed: false });
    const { ticketId, startThread } = await first.core.createTicket({ source: SOURCE, triggerId: brief.triggerId, brief: "work" });
    await withTimeout(hold.reached, "the start phase, held before its own commit");

    // Received through the core itself, as `fell`'s own poke is: the delivery commit it triggers is where the process
    // dies, so the messenger's own call would never return the Trigger this test needs to name.
    const t1 = { source: SOURCE, triggerId: "t1-start-phase" };
    void first.core
      .receive({ ...t1, threadKeys: [threadKey(startThread)], author: { id: "person-1", name: "Person" }, text: FOLLOW_TEXT, addressed: true, receivedAt: 0, raw: {} })
      .catch(() => undefined);
    await withTimeout(crash.hit, "the delivery's own commit, then the kill");
    // The storage is armed now, so the start phase this releases cannot commit either: it is cut off exactly where a
    // kill would have cut it off, with its period still unstarted and T1 already in the ledger.
    hold.release();
    await fell(first, crash);

    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1, at: "ticket.before-start-commit" });

    // The open that actually performs the release (the first one run with `routing.fanout` on, since reopenUntilFaulted's
    // own internal reopens never set it) is killed right after releaseFaultedTriggers' one commit lands.
    let killed = false;
    const failpoint = (name: string) => {
      if (name === "recovery.after-release" && !killed) {
        killed = true;
        throw new Error("killed right after the faulted release's commit landed");
      }
    };
    await assert.rejects(
      startPivot({
        main,
        exec,
        executor: executor.extension,
        messenger: messenger.restart(),
        storage: shield(base),
        routing: { fanout: true },
        testHooks: { failpoint },
      }),
      /killed right after/,
      "the caller sees the crash even though the release's commit already landed",
    );

    const secondTelemetry = observedTelemetry();
    const secondEvents: PivotEvent[] = [];
    const second = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      telemetry: secondTelemetry,
      routing: { fanout: true },
      onEvent: (event) => void secondEvents.push(event),
    });
    try {
      const disposition = await second.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(
        disposition,
        { kind: "main-session", candidates: [ticketId], started: [], delivered: [] },
        "the release the crashed open already committed resumed like any other durable input: T1 is Main's again, once",
      );

      const created = await second.core.createTicket({ source: SOURCE, triggerId: t1.triggerId, brief: "pick T1 back up as new work" });
      assert.equal(created.created, true, "create_ticket for T1 is accepted now that fan-out no longer owns it");

      // The release itself already landed in the crashed open's own commit; this boot only resumes a durable input
      // that commit already submitted. It must not emit a second handback: Recovery here re-reads an already-pruned
      // `pending` index and releaseFaultedTriggers finds nothing left to release.
      const handbacks = secondEvents.filter((event) => event.kind === "disposition" && event.outcome === "handback");
      assert.equal(handbacks.length, 0, "the second boot emits no handback event: nothing was left to release");
    } finally {
      await second.stop();
    }
  },
);

// F3b's own fix added TicketThreadsDoc.pending without bumping the document's version, so a doc stored before that
// row existed (`{threads: [...]}`, no `pending`) came back from `tx.doc` unchanged, and every reader of `.pending`
// (deliver.ts's hand-over mirror, recovery.ts's faulted-period scan, handback.ts's releaseRecord) threw. This test
// seeds exactly that pre-row shape directly in storage, then drives it through the hand-over that writes the key and
// the faulted boot that reads it back and prunes it.
test(
  "F3b-legacy-pending: a TicketThreadsDoc stored before `pending` existed survives a hand-over and the faulted boot that reads its key back",
  TEST_OPTIONS,
  async () => {
    const main = mainForFollowUps();
    const executor = profileExecutor({ submit: true });
    const base = new MemoryStorage();
    let messenger = createFakeMessenger();

    // Session A: create the ticket and stop. A brand-new doc always gets `pending` from `initial()`, so the legacy
    // shape can only be seeded once no live session still caches the doc; the held gate keeps the first turn from
    // reporting and sealing the period before that stop.
    const execA = gatedExec({ gates: { 0: new Promise(() => {}) } });
    const first = await startPivot({ main, exec: execA, executor: executor.extension, messenger, storage: shield(base) });
    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
    await first.stop();

    const address = { kind: "pivot.ticket-threads", scope: { kind: "session" as const }, key: ticketId };
    const record = await base.findDocument(address, "current", ctx);
    assert.ok(record, "the Ticket's own TicketThreadsDoc already exists after create_ticket");
    const stored = await base.document(record!.id, "current", ctx);
    assert.ok(stored, "its current content is readable");
    const legacyValue = { threads: stored!.value.threads };
    await commitWrites(base, [{ type: "document.change", id: record!.id, content: { kind: "base", version: 1, value: legacyValue } }], ctx);

    // Session B: routing.fanout on, the legacy doc genuinely uncached by any live session. Hand T1 over: deliver.ts's
    // own `.pending` read and write run first, against the doc exactly as a pre-row process would have left it.
    const hold = deferred();
    const execB = gatedExec({ gates: { 0: hold.promise } });
    const crash = crashAt("settle.before-seal");
    const telemetry = observedTelemetry();
    messenger = messenger.restart();
    const second = await startPivot({
      main,
      exec: execB,
      executor: executor.extension,
      messenger,
      storage: crash.wrap(base),
      testHooks: crash.hooks,
      restartLimit: FAULT_LIMIT,
      telemetry,
      routing: { fanout: true },
    });
    await withTimeout(execB.whenCalls(1), "the resumed run, held at the gate");
    const t1 = await post(second, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "T1 to land in X's deliveries ledger despite the legacy doc");
    await telemetry.waitEnded("pivot.deliver");

    const dispositionBefore = await second.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
    assert.deepEqual(dispositionBefore, { kind: "ticket", ticketId }, "the hand-over lands despite the legacy doc, not lost to a thrown TypeError");

    hold.resolve();
    await fell(second, crash);
    messenger = await reopenUntilFaulted({ main, exec: execB, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });

    // Session C: boots with a faulted period. noticeFaulted's releaseFaultedTriggers (recovery.ts) reads the legacy
    // doc and asks releaseRecord (handback.ts) about its one key; neither throws, and boot does not fail.
    const third = await startPivot({
      main,
      exec: execB,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      routing: { fanout: true },
    });
    try {
      const periods = await third.probe.periods(ticketId);
      assert.equal(periods.at(-1)?.status, "faulted", "X's only period ends faulted, its Report recorded and its seal lost");

      const dispositionAfter = await third.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(dispositionAfter, { kind: "ticket", ticketId }, "the boot read the legacy doc's key and the rule refused it, rather than failing on a missing field");
    } finally {
      await third.stop();
    }
  },
);

// The stale-key half of the same bug: a period that ends on its own Report (not a release) never pruned the pending
// index, so a Trigger that period already answered stayed in the session-scoped list for ever. A later, unrelated
// Resume of the same Ticket that itself faults would then sweep that old key up too, through the very release this
// suite's other tests prove is otherwise correct, and hand an already-settled Trigger back to Main a second time.
test(
  "F3b-stale-pending: a period that ends on its own Report prunes the Trigger it delivered, so a later Resume's fault cannot hand it back again",
  TEST_OPTIONS,
  async () => {
    const main = mainForFollowUps();
    const ACK = "looking into it";
    // Call 0 only acknowledges, so T1 lands mid-period; call 1 fires once T1 is delivered and reports ready, ending
    // period 1 with T1 fully answered. settle.before-seal fires once per period's own seal (success or fault), so
    // `hit: 2` lets period 1 settle normally and crashes only period 2, the Resume this test drives into a fault.
    const exec = gatedExec({
      plan: (last) =>
        last.role === "toolResult" ? say("finished") : last.text.includes(FOLLOW_MARKER) ? call("report", { state: "ready", text: RESULT2, evidence: "checked the follow-up" }) : say(ACK),
    });
    const executor = profileExecutor({ submit: true });
    const base = new MemoryStorage();
    let messenger = createFakeMessenger();
    const crash = crashAt("settle.before-seal", 2);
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
    });

    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
    await withTimeout(exec.whenReturned(1), "the ack turn");

    const t1 = await post(first, startThread, FOLLOW_TEXT);
    await withTimeout(executor.whenDelivered(1), "T1 to land in X's deliveries ledger");
    await withTimeout(exec.whenReturned(2), "the Report turn that answers T1 and ends period 1");
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "period 1 to end and seal");

    const periods1 = await first.probe.periods(ticketId);
    assert.equal(periods1.at(-1)?.status, "completed", "period 1 completed normally, T1 fully answered");

    const dispositionMid = await first.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
    assert.deepEqual(dispositionMid, { kind: "ticket", ticketId }, "T1 stays owned by the Ticket that answered it, not released");

    // Resume X with T2 through Main's own FOLLOW: card, same as the existing F3b resume tests: a completed ticket is
    // still a `delivery: "resume"` candidate, not refused.
    await post(first, startThread, "FOLLOW: are you still there");
    await withTimeout(executor.whenStarted(2), "the Resume to start a second period on X");

    await fell(first, crash);
    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });

    const final = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      routing: { fanout: true },
    });
    try {
      const periods = await final.probe.periods(ticketId);
      assert.deepEqual(
        periods.map((period) => period.status),
        ["completed", "faulted"],
        "period 1 is still completed and only the Resume, period 2, faulted",
      );

      const dispositionAfter = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(
        dispositionAfter,
        { kind: "ticket", ticketId },
        "T1 is untouched by period 2's fault: it was already answered in period 1 and pruned from the pending index then, so Recovery's release never sees its stale key",
      );
    } finally {
      await final.stop();
    }
  },
);

// F3d: a second-family verifier found that deliver.ts's resumed branch (reached when the Ticket's latest period has
// already ended) never mirrors its Trigger into TicketThreadsDoc.pending, unlike the live branch just above it; a
// later no-Report fault was feared to strand it, the same way F3b's confirmed loss stranded T1 before that row's fix.
// Reproduced here by holding receive.after-fanout-commit (the fan-out routing commit already landed: the Disposition
// and, since F4b/fa9e8d2, the `pending` key too) while X's open period ends on its own Report, so the paused `deliver`
// call resumes only after X has already ended and takes the resumed branch instead of the live one.
//
// It does not strand: F4b's commit in receive.ts writes `pending` before `deliver` is ever called, for every fan-out
// hand-over, regardless of which branch `deliver` takes once it runs. `deliver`'s resumed branch itself still writes
// no mirror of its own, but by the time it runs the key this test's own release depends on is already there, placed
// by the caller, not the callee. F3d is closed on this reachability check: no source change, this test is the proof.
test(
  "F3d: a fan-out hand-over that lands on deliver's resumed branch is still named by `pending` at the faulted boot, because receive.ts's F4b commit wrote the key before `deliver` ran",
  TEST_OPTIONS,
  async () => {
    const main = mainForFollowUps();
    const execHold = deferred();
    const exec = gatedExec({ gates: { 0: execHold.promise } });
    const executor = profileExecutor({ submit: true });
    const base = new MemoryStorage();
    let messenger = createFakeMessenger();
    // receive.after-fanout-commit: paused right after the fan-out routing commit lands, before `deliver` is called.
    const route = holdAt("receive.after-fanout-commit");
    // settle.before-seal, hit 2: period 1's own seal (hit 1) is left alone so it completes on its own Report; the
    // Resume's first seal attempt (hit 2) is where this test crashes it into the restart-limit fault.
    const crash = crashAt("settle.before-seal", 2);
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
    });

    const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the first run, held at the gate");

    // T1's own hand-over: fan-out routes it to X (the only open subscriber); the routing commit lands, then the
    // call pauses right there, before `deliver` ever runs.
    const t1Promise = post(first, startThread, FOLLOW_TEXT);
    await withTimeout(route.reached, "the fan-out routing commit to land, before deliver runs");

    // While paused, X's own period ends on its own Report: by the time the paused call resumes into `deliver`, the
    // Ticket it targets has already ended, so `deliver` must take the resumed branch, not the live one.
    execHold.resolve();
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "period 1 to end and seal before deliver ever runs");
    const periodsBeforeDeliver = await first.probe.periods(ticketId);
    assert.equal(periodsBeforeDeliver.at(-1)?.status, "completed", "period 1 ended on its own Report, not fan-out's doing");

    route.release();
    const t1 = await withTimeout(t1Promise, "T1's hand-over to finish, now on the resumed branch");

    const periodsAfterDeliver = await first.probe.periods(ticketId);
    assert.equal(periodsAfterDeliver.length, 2, "deliver started a second period: the resumed branch, not a live delivery");
    assert.equal(periodsAfterDeliver.at(-1)?.reason, "resume", "the second period is a Resume, carrying T1 in TicketInput.resume, not the ledger");

    const dispositionBefore = await first.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
    assert.deepEqual(dispositionBefore, { kind: "ticket", ticketId }, "T1 is still owned by X, now through the resumed period");

    // The Resume (period 2) faults with no Report, the same restart-limit loop every other faulted test in this
    // suite uses; settle.before-seal's hit 2 is this period's first seal attempt, period 1's own hit 1 having
    // already passed uncrashed above.
    await fell(first, crash);
    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });

    const final = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: messenger.restart(),
      storage: shield(base),
      routing: { fanout: true },
    });
    try {
      const periods = await final.probe.periods(ticketId);
      assert.deepEqual(
        periods.map((period) => period.status),
        ["completed", "faulted"],
        "period 1 is still completed; only the Resume, period 2, faulted",
      );

      // The claim this test settles: even though deliver.ts's resumed branch writes no mirror of its own,
      // receive.ts's F4b commit already put T1's key in `pending` before `deliver` ever ran, so Recovery's
      // releaseFaultedTriggers (fed by that same index) finds it at the faulted boot. What it then does with it is
      // the rule's call, and here the Resume period reported on T1 before its seal faulted, so the answer is no.
      const dispositionAfter = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(dispositionAfter, { kind: "ticket", ticketId }, "T1 is neither stranded nor relayed twice: the Resume's own Report is what holds it");

      await assert.rejects(
        final.core.createTicket({ source: SOURCE, triggerId: t1.triggerId, brief: "pick T1 back up as new work" }),
        (error: unknown) => error instanceof CoreError && error.code === "trigger_owned",
        "T1 is still the Ticket's",
      );
    } finally {
      await final.stop();
    }
  },
);
