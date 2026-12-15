// #701: Main's queue budget. An input that is no person's message — a Report, an inbox note, a job's end, a Watchdog's
// notice — waits for the end of the run that is going while that run is young, and joins the run at its next boundary
// once it has outlasted the wait budget (`WAIT_BUDGET_MS`): its wait is then the rest of the step that is going (the
// model call and its tool round), not the rest of the run. Nothing is lost, nothing is repeated, and the boundary places
// its inputs in the order they were admitted. A person's own message keeps `input.mode`.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { entryId, threadKey, type ExecutorExtension, type Trigger, type WatchdogFactory } from "@pivot/extension-api";
import { createFakeExecutor, waitUntil } from "@pivot/extension-api/testing";
// `WAIT_BUDGET_MS` in src/input-mode.ts: the budget these tests age a run past. Kept as a number here so that a test
// on a commit without the budget fails on what the policy does, not on a missing export.
const WAIT_BUDGET_MS = 10_000;
import { SUBMISSION_RECORD } from "../src/observe.ts";
import {
  call,
  consoleTrigger,
  deferred,
  observedTelemetry,
  quiesce,
  say,
  scripted,
  whenAssigned,
  withPivot,
  withTimeout,
  type ObservedTelemetry,
  type Scripted,
} from "./kit.ts";
import { newTicket } from "./follow-kit.ts";

const OPTIONS = { timeout: 30_000 };

// An Executor that starts its Assignment and reports nothing: the Reports these tests send are the test's own.
function quietExecutor(): { readonly ext: ExecutorExtension; readonly started: Promise<void> } {
  const started = deferred();
  return {
    started: started.promise,
    ext: {
      kind: "executor",
      name: "quiet",
      description: "Reports on demand.",
      async start() {
        started.resolve();
      },
      async deliver() {},
      async stop() {},
    },
  };
}

const submissions = (telemetry: ObservedTelemetry, prefix: string) =>
  telemetry.inner
    .getSpans()
    .filter((span) => span.name === SUBMISSION_RECORD && typeof span.attributes.request === "string" && (span.attributes.request as string).startsWith(prefix));

// A Report's own card in Main's context: the relay entry, never a tool result that happens to quote the Ticket's report.
const isCard = (message: { readonly role: string; readonly text: string }, text: string): boolean =>
  message.role === "user" && message.text.startsWith("[report ticket ") && message.text.includes(text);

// The model calls that read that Report for the first time: a call whose context holds its card and whose predecessor's did not.
function introducedIn(main: Scripted, text: string): number[] {
  return main.conversations.flatMap((messages, index) => {
    const has = messages.some((message) => isCard(message, text));
    const had = index > 0 && main.conversations[index - 1]!.some((message) => isCard(message, text));
    return has && !had ? [index] : [];
  });
}

const occurrencesIn = (messages: readonly { readonly role: string; readonly text: string }[], text: string): number =>
  messages.filter((message) => isCard(message, text)).length;

test("QB0: a Report admitted while the run is still young waits for its end, as the budget allows", OPTIONS, async () => {
  const clock = { t: 1_800_000_000_000 };
  const gate = deferred();
  const busy = deferred();
  const telemetry = observedTelemetry();
  const main: Scripted = scripted(async (last) => {
    if (last.text.includes("hold-me")) {
      busy.resolve();
      await gate.promise;
      return say("ok");
    }
    return say("ok");
  });
  const { ext, started } = quietExecutor();
  await withPivot({ main, executor: ext, telemetry, now: () => clock.t }, async (pivot) => {
    const { ticketId } = await newTicket(pivot, () => started, "work");
    await whenAssigned(pivot, telemetry, ticketId);
    await pivot.core.receive(consoleTrigger("busy", "hold-me"));
    await withTimeout(busy.promise, "the gated Main call");
    // No time passes: the run is inside the wait budget, so the Report waits for the run to end.
    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "report body" })).result, "accepted");
    gate.resolve();
    await quiesce(pivot);

    const placed = submissions(telemetry, "report:").filter((span) => span.attributes.stage === "placed");
    assert.equal(placed.length, 1);
    assert.equal(placed[0]!.attributes.whenBusy, "followUp", "inside the budget the admission is a follow-up");
    assert.equal(placed[0]!.attributes.joined, false, "the Report waited for the run to end and was placed by the next run");
  });
});

test("QB1: Reports behind a run past the budget join its next boundaries, one per boundary, each once and in order", OPTIONS, async () => {
  const clock = { t: 1_800_000_000_000 };
  const gate = deferred();
  const busy = deferred();
  const telemetry = observedTelemetry();
  let relays = 0;
  const main: Scripted = scripted(async (last) => {
    if (last.text.includes("hold-me")) {
      busy.resolve();
      await gate.promise;
      // A tool round: the boundary after it is where the first queued Report is placed.
      return call("read_tickets", {});
    }
    if (last.text.startsWith("[report ticket ")) {
      relays += 1;
      // One more tool round after each of the first two Reports, so the next boundary comes inside the same run.
      return relays < 3 ? call("read_tickets", {}) : say("relayed");
    }
    return say("ok");
  });
  const { ext, started } = quietExecutor();
  await withPivot({ main, executor: ext, telemetry, now: () => clock.t }, async (pivot) => {
    const tickets: string[] = [];
    for (let n = 1; n <= 3; n += 1) {
      const { ticketId } = await newTicket(pivot, () => started, `work ${n}`);
      await whenAssigned(pivot, telemetry, ticketId);
      tickets.push(ticketId);
    }
    await pivot.core.receive(consoleTrigger("busy", "hold-me"));
    await withTimeout(busy.promise, "the gated Main call");
    // The run has now been going longer than the wait budget.
    clock.t += WAIT_BUDGET_MS + 1;
    // All three Reports arrive while that one run is going.
    for (const [index, ticketId] of tickets.entries()) {
      assert.equal((await pivot.core.report({ ticketId, state: "progress", text: `report-${index + 1} body` })).result, "accepted");
    }
    gate.resolve();
    await quiesce(pivot);

    // Each Report found the run past the budget and nothing queued that waits for the run's end: it joined the run at a
    // boundary of its own, one per boundary.
    const placed = submissions(telemetry, "report:").filter((span) => span.attributes.stage === "placed");
    assert.equal(placed.length, 3, "three Reports were placed");
    for (const span of placed) {
      assert.equal(span.attributes.joined, true, `${String(span.attributes.request)} joined the run that was going, not a run of its own`);
      assert.equal(span.attributes.whenBusy, "steer", "the admission, and so the record, names the mode it was made with");
      assert.equal(typeof span.attributes["wait.ms"], "number");
    }

    // Main read each Report in a call of its own, in the order they were admitted, and none is repeated.
    const calls = [1, 2, 3].map((n) => introducedIn(main, `report-${n} body`));
    assert.ok(calls.every((found) => found.length === 1), `each Report was read in exactly one call: ${JSON.stringify(calls)}`);
    const [first, second, third] = calls.map((found) => found[0]!);
    assert.ok(first! < second! && second! < third!, `the Reports were read in admission order: ${JSON.stringify(calls)}`);
    const last = main.conversations.at(-1)!;
    for (const n of [1, 2, 3]) assert.equal(occurrencesIn(last, `report-${n} body`), 1, `report-${n} is in Main's context once`);
    const entries = (await pivot.core.entries({ conversation: "main", limit: 60 })).items.filter((entry) => entry.report !== undefined);
    assert.equal(entries.length, 3, "three Report entries, one per Report");
  });
});

test("QB2: an inbox note about a handled Report joins Main's run at its next boundary too", OPTIONS, async () => {
  const clock = { t: 1_800_000_000_000 };
  const gate = deferred();
  const busy = deferred();
  const telemetry = observedTelemetry();
  const main: Scripted = scripted(async (last) => {
    if (last.text.includes("hold-me")) {
      busy.resolve();
      await gate.promise;
      return call("read_tickets", {});
    }
    return say("ok");
  });
  const { ext, started } = quietExecutor();
  await withPivot({ main, executor: ext, telemetry, now: () => clock.t }, async (pivot) => {
    const { ticketId } = await newTicket(pivot, () => started, "work");
    await whenAssigned(pivot, telemetry, ticketId);
    assert.equal((await pivot.core.report({ ticketId, state: "ready", text: "the result" })).result, "accepted");
    await quiesce(pivot);

    // Main is busy with a person's message when the person handles the Report in the Inbox.
    await pivot.core.receive(consoleTrigger("busy", "hold-me"));
    await withTimeout(busy.promise, "the gated Main call");
    clock.t += WAIT_BUDGET_MS + 1;
    await pivot.core.inbox({ kind: "handle", ticketId, how: "explicit" });
    gate.resolve();
    await quiesce(pivot);

    const placed = submissions(telemetry, "inbox:").filter((span) => span.attributes.stage === "placed");
    assert.equal(placed.length, 1, "the note was placed once");
    assert.equal(placed[0]!.attributes.joined, true, "the note joined the run that was going");
    assert.equal(placed[0]!.attributes.whenBusy, "steer");
    const last = main.conversations.at(-1)!;
    assert.equal(last.filter((message) => message.text.includes("the person handled the ready Report")).length, 1, "the note is in Main's context once");
  });
});

test("QB3: a job's end that arrives during a Main run joins that run at its next boundary", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-queue-budget-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const go = join(dir, "go");
  const quote = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;
  const command = `until [ -f ${quote(go)} ]; do sleep 0.02; done; echo job-output-here`;
  const clock = { t: 1_800_000_000_000 };
  const gate = deferred();
  const busy = deferred();
  const telemetry = observedTelemetry();
  const main: Scripted = scripted(async (last) => {
    const run = last.role === "user" && last.text.startsWith("[trigger ") ? /RUN (.+)$/m.exec(last.text) : null;
    if (run) return call("bash", { command: run[1]! });
    if (last.text.includes("hold-me")) {
      busy.resolve();
      await gate.promise;
      // The tool round whose boundary takes the job's end in.
      return call("read_tickets", {});
    }
    return say("ok");
  });
  await withPivot({ main, executor: createFakeExecutor(), codingTools: [{ tool: "bash", scope: "both", backgroundSeconds: 1 }], telemetry, now: () => clock.t }, async (pivot) => {
    await pivot.core.receive(consoleTrigger("m1", `RUN ${command}`));
    // A message arriving while the command runs detaches it into a job at once; the shell runner's own background timer
    // reads the same frozen clock, so the arrival is what moves the command to the background here.
    await pivot.core.receive(consoleTrigger("wake", "and something else"));
    await waitUntil(async () => (await pivot.core.jobs()).some((job) => job.state.kind === "running"), "the command to move to a background job");
    await withTimeout(pivot.probe.mainIdle(), "Main to settle after the wake message");
    await pivot.core.receive(consoleTrigger("busy", "hold-me"));
    await withTimeout(busy.promise, "the gated Main call");
    // The run has now been going longer than the wait budget.
    clock.t += WAIT_BUDGET_MS + 1;
    // The job ends while that run is held: its end is queued behind the run.
    await writeFile(go, "");
    await waitUntil(
      async () => submissions(telemetry, "job:").some((span) => span.attributes.stage === "queued"),
      "the job's end to be admitted while Main is busy",
    );
    gate.resolve();
    await quiesce(pivot);

    const placed = submissions(telemetry, "job:").filter((span) => span.attributes.stage === "placed");
    assert.equal(placed.length, 1, "the job's end was placed once");
    assert.equal(placed[0]!.attributes.joined, true, "it joined the run that was going, not a run of its own");
    assert.equal(placed[0]!.attributes.whenBusy, "steer");
    assert.equal(typeof placed[0]!.attributes["wait.ms"], "number");
    const last = main.conversations.at(-1)!;
    assert.equal(last.filter((message) => message.text.includes("[job j1 finished]")).length, 1, "the job's end is in Main's context once");
  });
});

test("QB4: a Watchdog's notice behind a run past the budget joins it at the next boundary", OPTIONS, async () => {
  const clock = { t: 1_800_000_000_000 };
  const gate = deferred();
  const busy = deferred();
  const telemetry = observedTelemetry();
  let notice: ((trigger: Trigger) => Promise<unknown>) | undefined;
  const factory: WatchdogFactory = () => ({
    kind: "watchdog",
    name: "queue-budget-watchdog",
    start: async (receive) => {
      notice = receive;
      return { stop: async () => undefined };
    },
  });
  const main: Scripted = scripted(async (last) => {
    if (last.text.includes("hold-me")) {
      busy.resolve();
      await gate.promise;
      return call("read_tickets", {});
    }
    return say("ok");
  });
  await withPivot({ main, executor: createFakeExecutor(), telemetry, now: () => clock.t, watchdogs: [factory] }, async (pivot) => {
    while (notice === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
    await pivot.core.receive(consoleTrigger("busy", "hold-me"));
    await withTimeout(busy.promise, "the gated Main call");
    clock.t += WAIT_BUDGET_MS + 1;
    await notice!({
      source: { entry: entryId("queue-budget-watchdog") },
      triggerId: "w1",
      threadKeys: [threadKey("console:chat-1")],
      author: { id: "watchdog" },
      text: "the build is late",
      addressed: true,
      receivedAt: clock.t,
      raw: {},
    } as never);
    gate.resolve();
    await quiesce(pivot);

    const placed = submissions(telemetry, "relay:").filter((span) => span.attributes.stage === "placed" && span.attributes.trigger === "queue-budget-watchdog:w1");
    assert.equal(placed.length, 1, "the notice was placed once");
    assert.equal(placed[0]!.attributes.whenBusy, "steer", "past the budget the notice joins the run that is going");
    assert.equal(placed[0]!.attributes.joined, true);
    const last = main.conversations.at(-1)!;
    assert.equal(last.filter((message) => message.text.includes("the build is late")).length, 1, "the notice is in Main's context once");
  });
});
