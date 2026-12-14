// #704: a finished job wakes its Ticket's Executor behind the running round, and every job end wakes a run of its own.
// Job ends that arrive while an earlier job's end is still waiting for the Executor's next boundary reach it as one
// message, at that boundary: one turn reads all of them, each result text is there once, and none is lost.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { waitUntil } from "@pivot/extension-api/testing";
import {
  CONSOLE_SOURCE,
  call,
  consoleTrigger,
  deferred,
  mainThatAnswersInText,
  observedTelemetry,
  quiesce,
  say,
  scripted,
  startPivot,
  workDirEnv,
  type ObservedTelemetry,
  type Started,
} from "./kit.ts";
import { ticketIdOf } from "../src/ids.ts";

const TEST_OPTIONS = { timeout: 60_000 };

// Every scripted model call takes this long: what the test compares is which boundary a job's end lands at, and a fake
// model that answers in 0 ms would make a later turn look as cheap as the same one.
const TURN_MS = 150;

const quote = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;

// A job's command: run until its release file appears, print one line, and leave a marker the test reads as the moment
// the process ended.
const commandFor = (dir: string, n: number): string =>
  `until [ -f ${quote(join(dir, `go${n}`))} ]; do sleep 0.02; done; echo job-output-${n}; touch ${quote(join(dir, `gone${n}`))}`;

const running = async (pivot: Started) => (await pivot.core.jobs()).filter((job) => job.state.kind === "running");

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;

// The job-end messages the Executor's conversation holds, oldest first: one stored entry per delivered message.
async function jobMessages(pivot: Started, ticketId: string) {
  const page = await pivot.core.entries({ conversation: { ticketId }, limit: 200 });
  return page.items.filter((entry) => entry.text.includes("[job ")).reverse();
}

// A job end reaches the Executor's conversation as one `pivot.deliver.handoff` span per message handed over for it.
const handoffs = (telemetry: ObservedTelemetry, count: number): Promise<void> => telemetry.waitEnded("pivot.deliver.handoff", count);

test("CE1: job ends arriving while a round runs reach the Executor as one message in one turn, each once", TEST_OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-job-coalesce-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const telemetry = observedTelemetry();
  const gate = deferred();
  const JOBS = 3;
  const callAt: number[] = [];
  let reporting = false;
  const exec = scripted(async (last, index) => {
    callAt.push(Date.now());
    if (index === 0) {
      const calls = Array.from({ length: JOBS }, (_, i) => fauxToolCall("bash", { command: commandFor(dir, i + 1) }));
      return fauxAssistantMessage(calls, { stopReason: "toolUse" });
    }
    if (last.text.includes("[job ")) {
      // A Report so the self-check loop ends here rather than nudging a run that already answered.
      reporting = true;
      await delay(TURN_MS);
      return call("report", { state: "idle", text: "noted the job's end" });
    }
    if (reporting) {
      reporting = false;
      return say("reported");
    }
    // The round the job ends arrive in: one long model call, as a provider request takes seconds on the real host.
    await gate.promise;
    await delay(TURN_MS);
    return say("still working");
  });
  const pivot = await startPivot({
    main: mainThatAnswersInText(),
    exec,
    builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    bashBackgroundSeconds: 1,
    env: workDirEnv,
    messengerless: true,
    telemetry,
  });
  try {
    await pivot.core.receive(consoleTrigger("m1", "run three slow commands"));
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    await waitUntil(async () => (await running(pivot)).length === JOBS, "three background jobs");
    await exec.whenCalls(2); // the long model call is in flight

    // All three jobs end while that model call still runs, so every job end is delivered behind the same round.
    const endedAt = new Map<number, number>();
    for (let n = 1; n <= JOBS; n += 1) await writeFile(join(dir, `go${n}`), "");
    await waitUntil(
      () => {
        for (let n = 1; n <= JOBS; n += 1) if (!endedAt.has(n) && existsSync(join(dir, `gone${n}`))) endedAt.set(n, Date.now());
        return endedAt.size === JOBS;
      },
      "the jobs to end",
      { pollMs: 5 },
    );
    await handoffs(telemetry, JOBS);

    // The round ends: the next boundary is where the Executor reads what the jobs ended with.
    gate.resolve();
    await waitUntil(async () => (await jobMessages(pivot, ticketId)).length > 0, "the Executor to read the job ends");
    await quiesce(pivot);

    const read = exec.calls.filter((call) => call.text.includes("[job "));
    assert.equal(read.length, 1, `the job ends reached the Executor in ${read.length} model calls; one message is one turn`);
    const firstJobCall = exec.calls.findIndex((call) => call.text.includes("[job "));
    assert.equal(firstJobCall, 2, "the job ends landed at the round's next boundary, not behind turns of their own");
    for (let n = 1; n <= JOBS; n += 1) assert.match(read[0]!.text, new RegExp(`\\[job j${n} finished]`), `the one turn carries job j${n}`);

    const messages = await jobMessages(pivot, ticketId);
    assert.equal(messages.length, 1, "the Executor's conversation holds the job ends as one message");
    const whole = (await pivot.core.entries({ conversation: { ticketId }, limit: 200 })).items.map((entry) => entry.text).join("\n");
    for (let n = 1; n <= JOBS; n += 1) {
      assert.match(messages[0]!.text, new RegExp(`job-output-${n}`), `job j${n}'s own output came with it`);
      assert.equal(occurrences(whole, `[job j${n} finished]`), 1, `job j${n}'s end is in the conversation once, not lost or repeated`);
    }

    // Measured here for the report: a job's end to the model call that reads it, with the scripted model's own turn time
    // the only latency after the boundary.
    const seenAt = callAt[firstJobCall]!;
    t.diagnostic(
      `CE1 measured: ${JOBS} job ends, ${read.length} turn(s); job end -> reading call ${Array.from({ length: JOBS }, (_, i) => seenAt - endedAt.get(i + 1)!).join("/")} ms`,
    );
  } finally {
    gate.resolve();
    await pivot.stop();
  }
});

test("CE2: a job end that arrives after the earlier one was read is its own message, never a repeat of it", TEST_OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-job-placed-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const telemetry = observedTelemetry();
  const gate = deferred();
  const held = deferred();
  let reporting = false;
  let heldFirst = false;
  const exec = scripted(async (last, index) => {
    if (index === 0) {
      const calls = [fauxToolCall("bash", { command: commandFor(dir, 1) }), fauxToolCall("bash", { command: commandFor(dir, 2) })];
      return fauxAssistantMessage(calls, { stopReason: "toolUse" });
    }
    if (last.text.includes("[job ")) {
      // Hold this run in its model call, so the other job's end arrives while a run is going and this one is read already.
      if (!heldFirst) {
        heldFirst = true;
        await held.promise;
      }
      reporting = true;
      await delay(TURN_MS);
      return call("report", { state: "idle", text: "noted the job's end" });
    }
    if (reporting) {
      reporting = false;
      await delay(TURN_MS);
      return say("reported");
    }
    await gate.promise;
    await delay(TURN_MS);
    return say("still working");
  });
  const pivot = await startPivot({
    main: mainThatAnswersInText(),
    exec,
    builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    bashBackgroundSeconds: 1,
    env: workDirEnv,
    messengerless: true,
    telemetry,
  });
  try {
    await pivot.core.receive(consoleTrigger("m1", "run two slow commands"));
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    await waitUntil(async () => (await running(pivot)).length === 2, "two background jobs");
    await exec.whenCalls(2); // the long model call is in flight

    // The first job ends behind the running round; the round ends and the Executor reads it, and holds in that run's own
    // model call so the other job's end arrives while a run is going and this one has been read already.
    await writeFile(join(dir, "go1"), "");
    await handoffs(telemetry, 1);
    gate.resolve();
    await exec.whenCalls(3);

    // The second job ends while the run that read the first one is still going: it is queued for the next boundary of
    // that run, and it must not carry job j1's end again.
    const before = exec.calls.length;
    await writeFile(join(dir, "go2"), "");
    await handoffs(telemetry, 2);
    await held.resolve();
    await waitUntil(async () => exec.calls.slice(before).some((call) => call.text.includes("[job j2 finished]")), "the Executor to read job j2's end");
    await quiesce(pivot);

    const messages = await jobMessages(pivot, ticketId);
    assert.equal(messages.length, 2, "each job's end that follows a read one is its own message");
    assert.match(messages[0]!.text, /\[job j1 finished]/);
    assert.doesNotMatch(messages[0]!.text, /\[job j2 finished]/);
    assert.match(messages[1]!.text, /\[job j2 finished]/);
    assert.doesNotMatch(messages[1]!.text, /\[job j1 finished]/, "the message read already is not delivered again");
    const whole = (await pivot.core.entries({ conversation: { ticketId }, limit: 200 })).items.map((entry) => entry.text).join("\n");
    for (const id of ["j1", "j2"]) assert.equal(occurrences(whole, `[job ${id} finished]`), 1, `job ${id}'s end is in the conversation once`);
  } finally {
    gate.resolve();
    held.resolve();
    await pivot.stop();
  }
});

test("CE3: a job's end waits out a short command still running in the Executor's call, as a Report does (#711)", TEST_OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-job-grace-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const telemetry = observedTelemetry();
  let reporting = false;
  const short = `touch ${quote(join(dir, "started"))}; until [ -f ${quote(join(dir, "go2"))} ]; do sleep 0.02; done; echo done-in-call`;
  const exec = scripted(async (last, index) => {
    if (index === 0) return call("bash", { command: commandFor(dir, 1) });
    if (index === 1) return call("bash", { command: short });
    if (last.text.includes("[job ")) {
      reporting = true;
      return call("report", { state: "idle", text: "noted the job's end" });
    }
    if (reporting) {
      reporting = false;
      return say("reported");
    }
    return say("waiting");
  });
  const pivot = await startPivot({
    main: mainThatAnswersInText(),
    exec,
    builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    bashBackgroundSeconds: 3,
    env: workDirEnv,
    messengerless: true,
    telemetry,
  });
  try {
    await pivot.core.receive(consoleTrigger("m1", "run one job and a short command"));
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    await waitUntil(async () => (await running(pivot)).length === 1, "the background job");
    await waitUntil(() => existsSync(join(dir, "started")), "the Executor's short command to start");

    // The job ends while the short command still runs, so its end reaches the Executor's inbox mid-call.
    await writeFile(join(dir, "go1"), "");
    await handoffs(telemetry, 1);
    await delay(200);
    // The command ends inside its call: no job is opened for it, and the next request reads both its output and the end.
    await writeFile(join(dir, "go2"), "");
    await waitUntil(async () => exec.calls.some((call) => call.text.includes("[job j1 finished]")), "the Executor to read the job's end");
    await quiesce(pivot);

    const jobs = await pivot.core.jobs();
    assert.equal(jobs.length, 1, `the short command finished in its call; the job list holds ${jobs.length} job(s)`);
    const entries = (await pivot.core.entries({ conversation: { ticketId }, limit: 200 })).items;
    assert.ok(entries.some((entry) => entry.kind === "tool_result" && entry.text.includes("done-in-call")), "the command's own output came back in the call");
    assert.equal(entries.filter((entry) => entry.text.includes("[job j1 finished]")).length, 1, "the job's end is in the conversation once");
  } finally {
    await writeFile(join(dir, "go1"), "").catch(() => undefined);
    await writeFile(join(dir, "go2"), "").catch(() => undefined);
    await pivot.stop();
  }
});
