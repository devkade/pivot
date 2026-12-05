// Background shell jobs end to end (`.scratch/main-never-blocks/issues/02`): a command Main runs never holds Main, it
// keeps running after the call lets go of it, and its end reaches whoever owns it by then.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { StartConfig, Started } from "./kit.ts";
import { call, deferred, parseReport, say, scripted, SOURCE, startPivot, withTimeout, type Last } from "./kit.ts";
import { crashAt, fell, profileExecutor, shield } from "./recovery-kit.ts";
import { waitUntil } from "@pivot/extension-api/testing";

const TEST_OPTIONS = { timeout: 60_000 };
const LIMIT_SECONDS = 2;
const HANDOVER_LIMIT_SECONDS = 1;
const ARRIVAL_LIMIT_SECONDS = 60;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const kill = (pid: number): void => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // already gone
  }
};

// Main runs the command a Trigger card spells as `RUN <command>` and says "ok" to everything else, so what a test reads
// is what reached Main, never a decision Main made. Only a Trigger card counts: a Ticket's own start notice quotes the
// brief, which carries the person's message and would otherwise start the command a second time.
function mainThatRuns() {
  return scripted((last: Last) => {
    const run = last.role === "user" && last.text.startsWith("[trigger ") ? /RUN (.+)$/m.exec(last.text) : null;
    if (run) return call("bash", { command: run[1]! });
    return say("ok");
  });
}

async function startJobs(options: Pick<StartConfig, "storage" | "testHooks" | "onReport" | "instance"> & { readonly limitSeconds?: number } = {}) {
  const executor = profileExecutor({ submit: true });
  const exec = scripted(() => say("working"));
  const main = mainThatRuns();
  const pivot = await startPivot({
    main,
    exec,
    executor: executor.extension,
    codingTools: [{ tool: "bash", scope: "main", mainCommandSeconds: options.limitSeconds ?? LIMIT_SECONDS }],
    ...options,
  });
  return { pivot, executor, exec, main };
}

const until = waitUntil;

const runningJob = async (pivot: Started) => (await pivot.core.jobs()).find((job) => job.state.kind === "running");

const shellQuote = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;
const waitForRelease = (path: string): string =>
  `until [ -f ${shellQuote(path)} ]; do if (( SECONDS >= 30 )); then exit 1; fi; sleep 0.05; done`;

test("JB1: a Trigger queued during Main's command detaches it at once, and Main answers the Trigger while it runs", TEST_OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-jb1-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const started = join(dir, "started");
  const { pivot, main } = await startJobs({ limitSeconds: ARRIVAL_LIMIT_SECONDS });
  let pid: number | undefined;
  try {
    await pivot.messenger.emit({ text: `RUN touch ${shellQuote(started)}; sleep 30`, addressed: true });
    await until(async () => existsSync(started), "the foreground command to start");
    assert.deepEqual(await pivot.core.jobs(), [], "the first Trigger has not detached the command");

    const sent = Date.now();
    await pivot.messenger.emit({ text: "the next thing", addressed: true });
    await until(async () => main.calls.some((item) => item.role === "user" && item.text.endsWith("\n\nthe next thing")), "Main to see the second message");
    const job = await runningJob(pivot);
    assert.ok(job, "the second Trigger detached the command");
    pid = job.pid;
    const took = Date.now() - sent;

    assert.ok(took < 15_000, `Main answered the second message ${took} ms after it was sent, without waiting for the command`);
    assert.ok(alive(pid), "the command is still running");
  } finally {
    if (pid !== undefined) kill(pid);
    await pivot.stop();
  }
});

test("JB2: a job past the limit becomes a Ticket of its own, and its Executor is told when it finishes", TEST_OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-jb2-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const go = join(dir, "go");
  const { pivot, executor, exec } = await startJobs({ limitSeconds: HANDOVER_LIMIT_SECONDS });
  try {
    await pivot.messenger.emit({ text: `RUN echo job-output-here; ${waitForRelease(go)}`, addressed: true });
    await withTimeout(executor.whenStarted(1), "the handover's Ticket to start its Executor");

    const brief = executor.starts[0]!.brief;
    assert.match(brief, /RUN echo job-output-here/, "the brief carries the person's own message");
    assert.match(brief, /do not run it again/);
    assert.match(brief, /Job j1 is already running this command/);
    await writeFile(go, "");

    await until(async () => exec.calls.some((item) => item.text.includes("[job j1 finished]")), "the Executor to be told the job finished");
    const told = exec.calls.find((item) => item.text.includes("[job j1 finished]"))!.text;
    assert.match(told, /exit 0/);
    assert.match(told, /job-output-here/, "the output comes with the end");

    await until(async () => (await pivot.core.jobs())[0]?.state.kind === "finished", "the record to say the job finished");
    const [job] = await pivot.core.jobs();
    assert.deepEqual(job?.state, { kind: "finished", exitCode: 0 });
    assert.equal(job?.owner.kind, "ticket");
  } finally {
    await writeFile(go, "").finally(() => pivot.stop());
  }
});

test("JB3: a job that finishes before the limit after it was detached reports to Main", TEST_OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-jb3-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const go = join(dir, "go");
  const { pivot, main } = await startJobs({ limitSeconds: ARRIVAL_LIMIT_SECONDS });
  try {
    await pivot.messenger.emit({ text: `RUN ${waitForRelease(go)}; echo done-in-time`, addressed: true });
    await pivot.messenger.emit({ text: "and something else", addressed: true });
    await until(async () => (await runningJob(pivot)) !== undefined, "the queued message to detach the command");
    await writeFile(go, "");
    await until(async () => main.calls.some((item) => item.text.includes("[job j1 finished]")), "Main to be told the job finished");
    const told = main.calls.find((item) => item.text.includes("[job j1 finished]"))!.text;
    assert.match(told, /exit 0/);
    assert.match(told, /done-in-time/);
    assert.match(told, /asked in thread \S+; tell the person there with reply/, "Main is told where the person asked");
    assert.equal((await pivot.core.jobs()).every((job) => job.owner.kind === "main"), true, "a job under the limit never changes owner");
  } finally {
    await writeFile(go, "").finally(() => pivot.stop());
  }
});

test("JB4: a Ticket that ends kills the job it owns", TEST_OPTIONS, async () => {
  const { pivot, executor } = await startJobs({ limitSeconds: HANDOVER_LIMIT_SECONDS });
  try {
    await pivot.messenger.emit({ text: "RUN sleep 120", addressed: true });
    await withTimeout(executor.whenStarted(1), "the handover's Ticket to start");
    const job = (await runningJob(pivot))!;
    assert.ok(alive(job.pid), "the job runs while its Ticket is open");

    await pivot.core.stop({ ticketId: executor.starts[0]!.ticketId });
    await until(async () => !alive(job.pid), "the job's process group to be killed with its Ticket");
    const [record] = await pivot.core.jobs();
    assert.equal(record?.state.kind, "killed");
  } finally {
    await pivot.stop();
  }
});

test("JB5: a job survives a reopen of the Harness and is delivered after it", TEST_OPTIONS, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-jobs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const go = join(dir, "go");
  const path = join(dir, "jobs.sqlite");
  const options = { limitSeconds: ARRIVAL_LIMIT_SECONDS };
  let pid = 0;
  {
    const { pivot } = await startJobs({ ...options, storage: await openNodeSqliteStorage(path) });
    try {
      await pivot.messenger.emit({ text: `RUN ${waitForRelease(go)}; echo survived-the-restart`, addressed: true });
      await pivot.messenger.emit({ text: "detach it", addressed: true });
      await until(async () => (await runningJob(pivot)) !== undefined, "the job record");
      pid = (await runningJob(pivot))!.pid;
      t.after(() => kill(pid));
    } finally {
      await pivot.stop();
    }
  }
  assert.ok(alive(pid), "the process group outlives the Pivot that started it");
  const { pivot, main } = await startJobs({ ...options, storage: await openNodeSqliteStorage(path) });
  try {
    await writeFile(go, "");
    await until(async () => main.calls.some((item) => item.text.includes("[job j1 finished]")), "the reopened Pivot to deliver the job");
    assert.match(main.calls.find((item) => item.text.includes("[job j1 finished]"))!.text, /survived-the-restart/);
  } finally {
    await pivot.stop();
  }
});

// Issue #137: Stop cancels the active request, not the queued Trigger and Report or the background Ticket.
test("JB6: abortMain stops the run and Main receives the queued Trigger and Report next", TEST_OPTIONS, async () => {
  const hold = "hold this request";
  const queued = "answer this after Stop";
  const result = "the Executor's report";
  const started = deferred();
  const cancelled = deferred();
  const main = scripted(async (last, _index, options) => {
    if (last.role === "user" && last.text.endsWith(`\n\n${hold}`)) {
      const signal = options?.signal;
      assert.ok(signal);
      signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
      started.resolve();
      await cancelled.promise;
    }
    return say("ok");
  });
  const executor = profileExecutor({ submit: false });
  const pivot = await startPivot({ main, executor: executor.extension });
  try {
    const first = await pivot.messenger.emit({ text: "start work" });
    const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: first.triggerId, brief: "work" });
    await executor.whenStarted(1);
    await pivot.probe.mainIdle();

    await pivot.messenger.emit({ text: hold });
    await withTimeout(started.promise, "Main's held request");
    const before = main.calls.length;
    await pivot.messenger.emit({ text: queued });
    assert.deepEqual(await pivot.core.report({ ticketId, state: "progress", text: result }), { result: "accepted", stage: "open" });
    assert.equal(main.calls.length, before, "neither queued input reached the held request");

    await withTimeout(pivot.core.abortMain(), "Main to stop");
    await withTimeout(cancelled.promise, "the held request to be cancelled");
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.stage, "open", "the background Ticket survived Stop");
    await withTimeout(pivot.probe.mainIdle(), "the next Main run to finish");
    const users = main.conversations.slice(before).flat().filter(({ role }) => role === "user");
    assert.deepEqual(
      {
        trigger: users.some(({ text }) => text.startsWith("[trigger ") && text.endsWith(`\n\n${queued}`)),
        report: users.some(({ text }) => parseReport(text)?.body === result),
      },
      { trigger: true, report: true },
      "Main saw both queued inputs after Stop",
    );
  } finally {
    cancelled.resolve();
    await pivot.stop();
  }
});

test("JB7: killJob stops a running job's process group", TEST_OPTIONS, async () => {
  const { pivot } = await startJobs();
  try {
    await pivot.messenger.emit({ text: "RUN sleep 60", addressed: true });
    await pivot.messenger.emit({ text: "detach it", addressed: true });
    await until(async () => (await runningJob(pivot)) !== undefined, "the job record");
    const job = (await runningJob(pivot))!;

    await pivot.core.killJob({ jobId: job.id });
    await until(async () => !alive(job.pid), "the process group to be gone");
    const [record] = await pivot.core.jobs();
    assert.equal(record?.state.kind, "killed");
    await pivot.core.killJob({ jobId: job.id });
  } finally {
    await pivot.stop();
  }
});

test("JB8: a command under the limit reaches Main as an ordinary result and opens no job", TEST_OPTIONS, async () => {
  const { pivot, main } = await startJobs();
  try {
    await pivot.messenger.emit({ text: "RUN echo quick-answer", addressed: true });
    await until(async () => main.conversations.flat().some((item) => item.role === "toolResult" && item.text.includes("quick-answer")), "the command's output");
    assert.deepEqual(await pivot.core.jobs(), [], "nothing is recorded for a command that finished in its call");
  } finally {
    await pivot.stop();
  }
});

test("JB9: only a live process group leader other than Pivot can be recorded or killed as a job", async () => {
  const { spawn } = await import("node:child_process");
  const { isJobGroupLeader, processStartedAt } = await import("../src/jobs.ts");
  const files = { out: "/dev/null", exit: "/dev/null" };
  const self = { pid: process.pid, startedAt: (await processStartedAt(process.pid)) ?? "", ...files };
  assert.equal(await isJobGroupLeader(self), false, "Pivot's own pid is refused");
  const child = spawn("/bin/sleep", ["5"], { detached: true, stdio: "ignore" });
  try {
    const leader = { pid: child.pid!, startedAt: (await processStartedAt(child.pid!)) ?? "", ...files };
    assert.equal(await isJobGroupLeader(leader), true, "a detached child leads its own group");
    assert.equal(await isJobGroupLeader({ ...leader, startedAt: "Thu Jan  1 00:00:00 1970" }), false, "a start time that does not match is a reused pid");
  } finally {
    child.kill("SIGKILL");
  }
});

test("JB10: an ended job that falls out of the recent list is queued for its files to be deleted", async () => {
  const { JOBS_KEPT, retire } = await import("../src/jobs.ts");
  const index: { running: string[]; recent: string[]; dropped?: string[] } = { running: [], recent: [] };
  for (let n = 1; n <= JOBS_KEPT + 2; n += 1) {
    index.running.push(`j${n}`);
    retire(index, `j${n}`);
  }
  assert.equal(index.recent.length, JOBS_KEPT);
  assert.deepEqual(index.dropped, ["j1", "j2"], "the two oldest ended jobs leave the list and wait for their files to go");
  retire(index, `j${JOBS_KEPT + 2}`);
  assert.deepEqual(index.dropped, ["j1", "j2"], "retiring the same job again drops nothing more");
});

test("JB11: a Pivot that dies after recording a kill and before the kill stops the process group when it reopens", TEST_OPTIONS, async () => {
  // The kill is committed before the group is signalled; a crash in between leaves a `killed` record over a live group
  // (issue #47). The reopened Pivot's job task must finish that kill from the record.
  const base = new MemoryStorage();
  const crash = crashAt("job.after-kill-commit");
  let pid = 0;
  {
    const { pivot } = await startJobs({ storage: crash.wrap(base), testHooks: crash.hooks });
    await pivot.messenger.emit({ text: "RUN sleep 60", addressed: true });
    await pivot.messenger.emit({ text: "detach it", addressed: true });
    await until(async () => (await runningJob(pivot)) !== undefined, "the job record");
    const job = (await runningJob(pivot))!;
    pid = job.pid;
    await pivot.core.killJob({ jobId: job.id }).catch(() => undefined);
    await fell(pivot, crash);
  }
  const { pivot } = await startJobs({ storage: shield(base) });
  try {
    await until(async () => !alive(pid), "the reopened Pivot to kill the group its record says was killed");
    const [record] = await pivot.core.jobs();
    assert.equal(record?.state.kind, "killed");
  } finally {
    kill(pid);
    await pivot.stop();
  }
});

test("JB12: a job that finishes between the exit-file read and the liveness check is finished, not lost (#142)", async () => {
  const { jobEnd } = await import("../src/jobs.ts");
  const files = { pid: 1, startedAt: "", out: "", exit: "" };
  // The command ends while the liveness check runs: the exit file is absent until then, present afterwards, and the
  // process is gone when it is looked at. Only a read taken after the check can see the file; this is the order a
  // loaded runner produced in CI.
  let written = false;
  const ended = await jobEnd(files, {
    readExit: async () => (written ? 0 : undefined),
    alive: async () => {
      written = true;
      return false;
    },
  });
  assert.deepEqual(ended, { kind: "finished", exitCode: 0 });

  const never = await jobEnd(files, { readExit: async () => undefined, alive: async () => false });
  assert.deepEqual(never, { kind: "lost" }, "a group that is gone with no exit code is still lost");
  const running = await jobEnd(files, { readExit: async () => undefined, alive: async () => true });
  assert.equal(running, undefined, "a live group with no exit code is still running");
});

for (const failure of ["handover", "ticket lookup"] as const) {
  test(`#105: ${failure} failure after adoption leaves the process and files with its observer`, TEST_OPTIONS, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "pivot-105-"));
    const go = join(dir, "go");
    const instance = basename(dir);
    const error = new Error(`temporary ${failure} failure`);
    const reports: unknown[] = [];
    const { pivot, main, exec } = await startJobs({
      instance,
      limitSeconds: HANDOVER_LIMIT_SECONDS,
      onReport: (report) => {
        if (report.kind === "extension_error") reports.push(report.error);
      },
      testHooks: {
        async failpoint(name, hit) {
          if (failure === "handover" && name === "create.after-open-thread" && hit === 1) throw error;
        },
      },
    });
    if (failure === "ticket lookup") {
      // Fail only the display-id read at the public API boundary; the real handover can still run.
      t.mock.method(pivot.core, "read", async () => {
        throw error;
      });
    }
    try {
      await pivot.messenger.emit({ text: `RUN echo before-detach; ${waitForRelease(go)}; echo after-detach`, addressed: true });
      await until(async () => main.conversations.flat().some((item) => item.role === "toolResult"), "Main to see the shell result");
      const reply = main.conversations.flat().find((item) => item.role === "toolResult")!.text;
      const [job] = await pivot.core.jobs();
      assert.ok(job, "the job was durably recorded before optional work failed");
      assert.match(reply, /Job j1 keeps running in the background/);
      assert.ok(alive(job.pid), "Main did not kill the adopted process");
      // The detached child writes this line itself, after Pivot has already answered, so it is a condition of its own:
      // waiting only for the tool result read the file before the child got as far as writing it.
      await until(async () => (await readFile(job.out, "utf8")) === "before-detach\n", "the detached command's first line to reach its output file");
      assert.deepEqual(reports, [error]);

      await writeFile(go, "");
      await until(() => Promise.resolve([...main.calls, ...exec.calls].some((item) => /\[job j1 finished\] exit 0\nbefore-detach\nafter-detach/.test(item.text))), "the observer to deliver the command's real result");
      assert.deepEqual((await pivot.core.jobs())[0]?.state, { kind: "finished", exitCode: 0 });
    } finally {
      await writeFile(go, "");
      await pivot.stop();
      await rm(dir, { recursive: true, force: true });
      await rm(join(tmpdir(), `pivot-${instance}`), { recursive: true, force: true });
    }
  });
}
