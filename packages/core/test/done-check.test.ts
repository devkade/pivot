// The done-when gate (done-check.ts): before a `ready` Report is recorded, the core runs the Ticket's one check command in
// the Ticket's own directory. A failing run refuses the Report and hands the end of its output back to the session, which
// can fix the cause in the same run; after the last refusal the next ready Report is accepted with the failure attached.
// The gate never keeps a Ticket open and never blocks a person, and a Ticket with no `doneWhen` never reaches the runner.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutorExtension } from "@pivot/extension-api";
import { waitUntil } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { DONE_CHECK_OUTPUT_CHARS, MAX_DONE_CHECK_REFUSALS, doneCheckRefusalText, outputEnd } from "../src/done-check.ts";
import { ticketIdOf } from "../src/ids.ts";
import type { DoneCheckResult, DoneChecks } from "../src/options.ts";
import { CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, startPivot, type StartConfig } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

// An Executor that never reports: the Ticket's period commits, sleeps on its settle signal, and the report this test makes
// is then the one the gate sees.
function quietExecutor(starts: { count: number }): ExecutorExtension {
  return {
    kind: "executor",
    name: "quiet",
    description: "Starts and never reports",
    async start() {
      starts.count += 1;
    },
    async deliver() {},
    async stop() {},
  };
}

type Asked = { readonly command: string; readonly ticketId: string; readonly dir: string | null };

// A runner that answers from a script and records what it was asked, so a test asserts both the measurement and the ask.
function scripted(results: readonly DoneCheckResult[]) {
  const calls: Asked[] = [];
  const runner: DoneChecks = {
    async run(input) {
      calls.push({ ...input });
      const next = results[calls.length - 1] ?? results[results.length - 1];
      assert.ok(next, "the test scripted a result for every run");
      return next;
    },
  };
  return { runner, calls };
}

const passed: DoneCheckResult = { exitCode: 0, output: "all 12 tests pass", timedOut: false };
const failed: DoneCheckResult = { exitCode: 1, output: "12 tests, 1 failing: expected 2, got 3", timedOut: false };

// One started Ticket, its period asleep in settle: the state a ready Report ends. `doneWhen` is fixed at creation, as a
// person's request is.
async function startedTicket(config: Omit<StartConfig, "main" | "executor" | "messengerless">, doneWhen: string | undefined) {
  const starts = { count: 0 };
  const main = mainThatAnswersInText();
  const pivot = await startPivot({ main, executor: quietExecutor(starts), messengerless: true, ...config });
  await pivot.core.receive(consoleTrigger("m1", "work"));
  const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
  await pivot.core.createTicket({ source: CONSOLE_SOURCE, triggerId: "m1", brief: "work", ...(doneWhen === undefined ? {} : { doneWhen }) });
  await waitUntil(() => starts.count > 0, "the Ticket's Assignment to start");
  return { pivot, ticketId, starts, main };
}

test("the gate measures the ticket's command, refuses the failing report, then accepts the passing one with Pivot's own line", OPTIONS, async () => {
  const { runner, calls } = scripted([failed, passed]);
  const { pivot, ticketId, main } = await startedTicket({ doneChecks: runner }, "pnpm test");
  try {
    const refused = await pivot.core.report({ ticketId, state: "ready", text: "done", evidence: "ran the tests by hand" });
    assert.ok(refused.result === "refused", "a failing check refuses the ready report");
    assert.equal(refused.stage, "open");
    assert.equal(refused.check.command, "pnpm test");
    assert.equal(refused.check.round, 1);
    assert.equal(refused.check.maxRounds, MAX_DONE_CHECK_REFUSALS);
    assert.match(refused.check.output, /1 failing/);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.stage, "open", "a refusal records nothing");

    const accepted = await pivot.core.report({ ticketId, state: "ready", text: "done", evidence: "ran the tests by hand" });
    assert.equal(accepted.result, "accepted");
    assert.equal(accepted.stage, "completed");

    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
    assert.match(view?.outcome?.evidence ?? "", /\[done-when\] `pnpm test` passed: exited 0/);
    assert.match(view?.outcome?.evidence ?? "", /ran the tests by hand/, "the session's own evidence is kept beside the measured line");
    assert.deepEqual(calls.map((call) => call.command), ["pnpm test", "pnpm test"]);
    assert.equal(calls[0]?.ticketId, ticketId);
    await waitUntil(() => main.calls.some((call) => call.text.includes("verification:")), "Main to receive both sources");
    assert.match(main.calls.at(-1)!.text, /Pivot measured the done-when command only; additional Executor evidence/);
  } finally {
    await pivot.stop();
  }
});

test("after the last refusal the next ready report is accepted with the failure attached, so a person is never blocked", OPTIONS, async () => {
  const { runner, calls } = scripted([failed, failed, failed, failed, { ...failed, output: "fifth failure" }, passed]);
  const { pivot, ticketId, main } = await startedTicket({ doneChecks: runner }, "pnpm test");
  try {
    for (let round = 1; round <= MAX_DONE_CHECK_REFUSALS; round += 1) {
      const refused = await pivot.core.report({ ticketId, state: "ready", text: `try ${round}` });
      assert.ok(refused.result === "refused");
      assert.equal(refused.check.round, round);
    }
    const accepted = await pivot.core.report({ ticketId, state: "ready", text: "last try" });
    assert.equal(accepted.result, "accepted");
    assert.equal(accepted.stage, "completed");
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.match(view?.outcome?.evidence ?? "", /\[done-when\] `pnpm test` failed: exited 1/);
    assert.equal(calls.length, 5);
    assert.match(view?.outcome?.evidence ?? "", /fifth failure/);
    await waitUntil(() => main.calls.some((call) => call.text.includes("verification:")), "Main to receive the last failure");
    const relay = main.calls.at(-1)!.text;
    assert.match(relay, /failed: exited 1 .*measured by Pivot/);
    assert.match(relay, /no Executor evidence; no independent review/);
  } finally {
    await pivot.stop();
  }
});

test("overlapping ready reports share the fifth run and cannot replace its evidence", OPTIONS, async () => {
  const fifth = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const runner: DoneChecks = {
    async run() {
      const round = ++calls;
      if (round === 5) {
        fifth.resolve();
        await release.promise;
      }
      return { ...failed, output: `failure ${round}` };
    },
  };
  const { pivot, ticketId } = await startedTicket({ doneChecks: runner }, "check");
  const ready = { ticketId, state: "ready", text: "done" } as const;
  try {
    for (let i = 0; i < 4; i++) await pivot.core.report(ready);
    const first = pivot.core.report(ready);
    await fifth.promise;
    const second = pivot.core.report(ready);
    // Let the second submission read the period before completing the held measurement.
    await pivot.core.report({ ticketId, state: "progress", text: "finishing" });
    release.resolve();
    const results = await Promise.all([first, second]);
    assert.equal(calls, 5);
    for (const result of results) {
      assert.ok(result.result === "refused");
      assert.equal(result.check.round, 5);
    }
    assert.equal((await pivot.core.report(ready)).result, "accepted");
    assert.match((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence ?? "", /failure 5/);
  } finally {
    release.resolve();
    await pivot.stop();
  }
});

test("invalid ready reports never measure or cache a check", OPTIONS, async () => {
  const { runner, calls } = scripted([passed]);
  const { pivot, ticketId } = await startedTicket({ doneChecks: runner }, "check");
  const ready = { ticketId, state: "ready", text: "done" } as const;
  const body = [{ title: "확인한 것", summary: "측정한 명령의 출력이 이 절에서 보입니다.", visuals: [{ kind: "markdown", text: "| 확인 | 결과 |\n| --- | --- |\n| 검사 | 통과 |" }] }] as const;
  const diagnostic = "```mermaid\nbad input\n```";
  try {
    for (const invalid of [
      { body, parts: { how: "duplicate" } },
      { text: diagnostic },
      { body: [{ title: "확인한 것", summary: "측정한 명령의 출력이 이 절에서 보입니다.", visuals: [{ kind: "markdown", text: diagnostic }] }] as const },
      { parts: { how: diagnostic } },
      { picture: { type: "pele", source: "bad input" } as const },
      { body, evidence: "x".repeat(65536) },
    ]) {
      await assert.rejects(pivot.core.report({ ...ready, ...invalid }), { code: "invalid_input" });
      assert.equal(calls.length, 0);
    }
    const result = await pivot.core.report({ ...ready, body, evidence: diagnostic });
    assert.equal(result.result, "accepted");
    assert.equal(calls.length, 1);
    assert.ok((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence?.startsWith(diagnostic));
  } finally {
    await pivot.stop();
  }
});

for (const phase of ["during check", "before commit"] as const) {
  test(`a new assignment ${phase} ignores the old ready report`, OPTIONS, async () => {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const hold = async () => {
      reached.resolve();
      await release.promise;
    };
    const { pivot, ticketId, starts } = await startedTicket({
      doneChecks: { async run() {
        if (phase === "during check") await hold();
        return phase === "during check" ? failed : passed;
      } },
      testHooks: { async failpoint(name, hit) {
        if (phase === "before commit" && name === "report.before-commit" && hit === 1) await hold();
      } },
    }, "check");
    try {
      const pending = pivot.core.report({ ticketId, state: "ready", text: "old result" });
      await reached.promise;
      await pivot.core.report({ ticketId, state: "failed", text: "end first period" });
      await pivot.core.receive(consoleTrigger("m2", "resume"), { deliverTo: ticketId });
      await waitUntil(() => starts.count === 2, "the new Assignment to start");
      release.resolve();
      assert.deepEqual(await pending, { result: "ignored", stage: "open" });
      const view = await pivot.core.read({ kind: "ticket", ticketId });
      assert.equal(view?.stage, "open");
      assert.equal(view?.outcome, undefined);
    } finally {
      release.resolve();
      await pivot.stop();
    }
  });
}

for (const gated of [true, false]) {
  test(`Main sees the evidence source with doneWhen ${gated ? "enabled" : "absent"}`, OPTIONS, async () => {
    const { runner } = scripted([passed]);
    const { pivot, ticketId, main } = await startedTicket({ doneChecks: runner }, gated ? "check" : undefined);
    try {
      const evidence = gated ? undefined : "```mermaid\nbad input\n```";
      await pivot.core.report({ ticketId, state: "ready", text: "done", evidence });
      const relay = () => main.calls.find((call) => call.text?.includes("verification:"))?.text;
      await waitUntil(() => relay() !== undefined, "Main to receive the ready report");
      if (gated) {
        assert.match(relay() ?? "", /passed: exited 0 .*measured by Pivot/);
        assert.doesNotMatch(relay() ?? "", /Executor evidence only/);
        assert.match(relay() ?? "", /no independent review/);
      } else {
        assert.match(relay() ?? "", /Executor evidence only/);
        assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, evidence);
      }
    } finally {
      await pivot.stop();
    }
  });
}

test("a run stopped at its time limit is a failure that says so", OPTIONS, async () => {
  const { runner } = scripted([{ exitCode: 124, output: "", timedOut: true }]);
  const { pivot, ticketId } = await startedTicket({ doneChecks: runner }, "sleep 900");
  try {
    const refused = await pivot.core.report({ ticketId, state: "ready", text: "done" });
    assert.ok(refused.result === "refused");
    assert.equal(refused.check.timedOut, true);
    assert.equal(refused.check.exitCode, 124);
  } finally {
    await pivot.stop();
  }
});

test("a ticket with no doneWhen never reaches the runner and its evidence is exactly what it sent", OPTIONS, async () => {
  const { runner, calls } = scripted([failed]);
  const { pivot, ticketId } = await startedTicket({ doneChecks: runner }, undefined);
  try {
    const accepted = await pivot.core.report({ ticketId, state: "ready", text: "done", evidence: "the surface I measured" });
    assert.equal(accepted.result, "accepted");
    assert.equal(accepted.stage, "completed");
    assert.deepEqual(calls, [], "no check command, no run");
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, "the surface I measured");
  } finally {
    await pivot.stop();
  }
});

test("a Pivot with no runner records the report as before, even for a ticket that carries a check", OPTIONS, async () => {
  const { pivot, ticketId } = await startedTicket({}, "pnpm test");
  try {
    const accepted = await pivot.core.report({ ticketId, state: "ready", text: "done", evidence: "nothing else" });
    assert.equal(accepted.result, "accepted");
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, "nothing else");
  } finally {
    await pivot.stop();
  }
});

test("a check runs only for a ready report", OPTIONS, async () => {
  const { runner, calls } = scripted([failed]);
  const { pivot, ticketId } = await startedTicket({ doneChecks: runner }, "pnpm test");
  try {
    const progress = await pivot.core.report({ ticketId, state: "progress", text: "still working", question: "carry on?" });
    assert.equal(progress.result, "accepted");
    assert.deepEqual(calls, [], "a question is not a completion claim");
    await pivot.core.report({ ticketId, state: "failed", text: "period ended" });
    const late = await pivot.core.report({ ticketId, state: "ready", text: "late" });
    assert.equal(late.result, "ignored");
    assert.deepEqual(calls, [], "a late report cannot start a check");
  } finally {
    await pivot.stop();
  }
});

test("create_ticket refuses a check that is not one command on one line", OPTIONS, async () => {
  const { runner } = scripted([passed]);
  const starts = { count: 0 };
  const pivot = await startPivot({ main: mainThatAnswersInText(), executor: quietExecutor(starts), messengerless: true, doneChecks: runner });
  try {
    await pivot.core.receive(consoleTrigger("m1", "work"));
    for (const doneWhen of ["", "   ", "pnpm test\nrm -rf /", "x".repeat(501)]) {
      await assert.rejects(
        () => pivot.core.createTicket({ source: CONSOLE_SOURCE, triggerId: "m1", brief: "work", doneWhen }),
        (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
        `doneWhen ${JSON.stringify(doneWhen)} is refused`,
      );
    }
  } finally {
    await pivot.stop();
  }
});

test("the check is measured exactly as the ticket stored it, without the whitespace Main left around it", OPTIONS, async () => {
  const { runner, calls } = scripted([passed]);
  const { pivot, ticketId } = await startedTicket({ doneChecks: runner }, "  pnpm run check:static  ");
  try {
    const accepted = await pivot.core.report({ ticketId, state: "ready", text: "done" });
    assert.equal(accepted.result, "accepted");
    assert.deepEqual(calls.map((call) => call.command), ["pnpm run check:static"]);
  } finally {
    await pivot.stop();
  }
});

test("a stop decided while the check runs wins: nothing is recorded and the report is ignored", OPTIONS, async () => {
  let release: ((result: DoneCheckResult) => void) | undefined;
  let running: (() => void) | undefined;
  const measuring = new Promise<void>((resolve) => {
    running = resolve;
  });
  const held: DoneChecks = {
    run: () =>
      new Promise((resolve) => {
        release = resolve;
        running?.();
      }),
  };
  const { pivot, ticketId } = await startedTicket({ doneChecks: held }, "pnpm test");
  try {
    const reporting = pivot.core.report({ ticketId, state: "ready", text: "done" });
    await measuring;
    await pivot.core.stop({ ticketId });
    release?.(failed);
    const result = await reporting;
    assert.equal(result.result, "ignored");
    assert.equal(result.stage, "stopped");
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "stopped");
    assert.equal(view?.outcome, undefined, "a stopped Ticket records no result");
  } finally {
    await pivot.stop();
  }
});

test("the refusal a session reads names the round, the command and the end of its output", () => {
  const refusal = doneCheckRefusalText({ command: "pnpm test", exitCode: 1, timedOut: false, output: "1 failing", round: 2, maxRounds: MAX_DONE_CHECK_REFUSALS });
  assert.match(refusal, /round 2 of 5/);
  assert.match(refusal, /3 rounds left/);
  assert.match(refusal, /`pnpm test` exited 1/);
  assert.match(refusal, /1 failing/);
  const last = doneCheckRefusalText({ command: "pnpm test", exitCode: 124, timedOut: true, output: "", round: MAX_DONE_CHECK_REFUSALS, maxRounds: MAX_DONE_CHECK_REFUSALS });
  assert.match(last, /stopped at its time limit/);
  assert.match(last, /It printed nothing/);
  assert.match(last, /the next ready report is accepted/);
});

test("the output a reader gets is the end of what the command printed, and a cut says so", () => {
  assert.equal(outputEnd("short"), "short");
  assert.equal(outputEnd("  padded\n\n"), "  padded");
  const long = `${"a".repeat(5000)}THE END`;
  const kept = outputEnd(long, DONE_CHECK_OUTPUT_CHARS);
  assert.ok(kept.endsWith("THE END"));
  assert.ok(kept.length <= DONE_CHECK_OUTPUT_CHARS + 64, "the cut notice is the only thing beyond the limit");
  assert.match(kept, /characters omitted/);
});
