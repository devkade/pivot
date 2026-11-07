import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { threadKey } from "@pivot/plugin-sdk";
import { createFakeMessenger } from "@pivot/plugin-sdk/testing";
import { CoreError } from "../src/errors.ts";
import { call, deferred, observedTelemetry, say, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { FAULT_APOLOGY, FOLLOW_MARKER, FOLLOW_TEXT, mainForFollowUps, newTicket, post, reopenUntilFaulted } from "./follow-kit.ts";
import { crashAt, fell, profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";
import { FAULT_LIMIT, gatedExec, RESULT2 } from "./stop-kit.ts";

// F3b reachability experiment (not a fix): with routing.fanout on, does a Ticket that faults with no Report really lose
// the Trigger fan-out handed it, or does the text come back through a later Resume? The decision in queue.md hinges on
// this. Both tests below drive the same fault (killed repeatedly at settle.before-seal until the restart limit gives
// up on the period, exactly how every other "faulted" test in this suite produces that status: grep crashAt("settle...
// in this directory), with T1 delivered to the open period before it ends. They differ only in whether the Executor's
// gated model call had already captured T1's text when it ran (readyPlan's `last` is captured at call time, before
// the gate is awaited: stop-kit.ts's gatedExec).

test(
  "F3b-reach-unconsumed: T1 lands in X's deliveries ledger while the Executor's held turn already captured its (T1-less) context; X then faults without ever reading T1, and a later Resume never carries T1's text to anyone",
  TEST_OPTIONS,
  async () => {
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
      executor: executor.plugin,
      messenger,
      storage: crash.wrap(base),
      testHooks: crash.hooks,
      restartLimit: FAULT_LIMIT,
      telemetry,
      routing: { fanout: true },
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

    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });
    const apologies = messenger.posts(threadKey(startThread)).filter((entry) => entry.text === FAULT_APOLOGY);
    assert.equal(apologies.length, 1, "(d) Main was told about the fault exactly once, in X's own thread");

    const finalTelemetry = observedTelemetry();
    const final = await startPivot({
      main,
      exec,
      executor: executor.plugin,
      messenger: messenger.restart(),
      storage: shield(base),
      telemetry: finalTelemetry,
      routing: { fanout: true },
    });
    try {
      const periods = await final.probe.periods(ticketId);
      assert.equal(periods.at(-1)?.status, "faulted", "X's only period ended faulted, no Report ever sealed");

      const dispositionAfter = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(dispositionAfter, { kind: "ticket", ticketId }, "(a, after Recovery) T1's disposition is unchanged: still owned by the dead ticket");

      await assert.rejects(
        final.core.createTicket({ source: SOURCE, triggerId: t1.triggerId, brief: "pick T1 back up as new work" }),
        (error: unknown) => error instanceof CoreError && error.code === "trigger_owned" && error.message.includes(ticketId),
        "(b) create_ticket for T1 is refused for ever, naming the dead ticket",
      );

      const deliveriesBeforeT2 = executor.deliveries.length;
      const startsBeforeT2 = executor.starts.length;
      const callsBeforeT2 = exec.calls.length;

      // X is a faulted candidate, not fan-out's sole live subscriber (candidates.ts's cardOf gives a terminal-faulted
      // period its own `stage: "faulted"`, not the "open" stageOf() gives an in-flight one, so fanoutOwnerOf's
      // open-stage filter excludes it): T2 falls back to Main, which decides to resume X with its own FOLLOW: card.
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
        "(e) T1's text never reached the Executor through the Resume",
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
      assert.deepEqual(dispositionFinal, { kind: "ticket", ticketId }, "T1's record is untouched by the Resume T2 started: still stuck on the dead ticket, for ever");
    } finally {
      await final.stop();
    }
  },
);

test(
  "F3b-reach-consumed (control): T1 lands in X's deliveries ledger and the Executor reads it in its own turn before X faults the same way; the outcome is identical, so consumption was never the reason T1 is lost",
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
      executor: executor.plugin,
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

    assert.ok(exec.calls[1]!.text.includes(FOLLOW_MARKER), "(control) the Executor's second turn read T1's delivered text, unlike the gated-call test");

    await fell(first, crash);
    messenger = await reopenUntilFaulted({ main, exec, executor, base, messenger, restartLimit: FAULT_LIMIT, kills: 1, faults: 1 });

    const finalTelemetry = observedTelemetry();
    const final = await startPivot({
      main,
      exec,
      executor: executor.plugin,
      messenger: messenger.restart(),
      storage: shield(base),
      telemetry: finalTelemetry,
      routing: { fanout: true },
    });
    try {
      const periods = await final.probe.periods(ticketId);
      assert.equal(periods.at(-1)?.status, "faulted", "(control) X still faults: reading T1 did not save the period, because the seal never ran");

      const dispositionAfter = await final.core.read({ kind: "disposition", source: SOURCE, triggerId: t1.triggerId });
      assert.deepEqual(dispositionAfter, { kind: "ticket", ticketId }, "(control) same as the unconsumed case: T1's disposition is unchanged, still owned by the dead ticket");

      await assert.rejects(
        final.core.createTicket({ source: SOURCE, triggerId: t1.triggerId, brief: "pick T1 back up as new work" }),
        (error: unknown) => error instanceof CoreError && error.code === "trigger_owned" && error.message.includes(ticketId),
        "(control) create_ticket for T1 is refused for ever here too",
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
    } finally {
      await final.stop();
    }
  },
);
