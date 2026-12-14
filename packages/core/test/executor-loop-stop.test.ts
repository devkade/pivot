// #700 (with #41): the built-in Executor's runs have no default turn limit. A Ticket that needs more than 120 tool
// rounds finishes in one run instead of being cut off and restarted, and a run that really loops is stopped by the same
// repeat signal Main has: the loop stop steers it once, then ends that run, and the self-check asks it to report.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PivotEvent } from "../src/events.ts";
import { ticketIdOf } from "../src/ids.ts";
import { EXECUTOR_LOOP_ROUNDS } from "../src/loop-stop.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, scripted, say, startPivot, withTimeout, workDirEnv, type Started } from "./kit.ts";

const OPTIONS = { timeout: 180_000 };

function workspace(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
  const workRoot = join(dir, "work");
  const notes = join(workRoot, ticketId, "notes");
  mkdirSync(notes, { recursive: true });
  return { dir, ticketId, notes, builtin: { workRoot, agentHome: join(dir, "home") } };
}

// One small file per round: the same call again would be a repeat loop, which the loop stop (justly) steers.
function writeNotes(notes: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const path = join(notes, `note-${index}.txt`);
    writeFileSync(path, `the same line\n`);
    return path;
  });
}

async function waitForReport(pivot: Started, ticketId: string, state: string): Promise<void> {
  await withTimeout(
    (async () => {
      for (;;) {
        const view = await pivot.core.read({ kind: "ticket", ticketId });
        if (view?.latestReport?.state === state || view?.outcome?.state === state) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })(),
    `the Ticket to report ${state}`,
    90_000,
  );
}

test("#700: a Ticket of 130 tool rounds finishes in one uncapped run instead of being cut off at 120 turns", OPTIONS, async () => {
  const { dir, ticketId, notes, builtin } = workspace("pivot-uncapped-");
  const rounds = 130;
  const paths = writeNotes(notes, rounds);
  const exec = scripted((last, index) => {
    if (index < rounds) return call("read", { path: paths[index]! });
    if (index === rounds) return call("report", { state: "ready", text: `read ${rounds} files`, evidence: last.text });
    return say("finished");
  });
  const pivot = await startPivot({ main: mainThatAnswersInText(), exec, builtin, codingTools: [{ tool: "read" }], env: workDirEnv, messengerless: true });
  try {
    await pivot.core.receive(consoleTrigger("m1", "read the note many times"));
    await waitForReport(pivot, ticketId, "ready");
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed", "the run was never cut off at a turn limit, so no continuation or restart was needed");
    assert.equal(await pivot.probe.executorSettings(ticketId).then((settings) => settings.maxTurns), undefined, "no default turn limit reaches the conversation (#41)");
    assert.equal(exec.calls.length, rounds + 1, `one run of ${rounds + 1} model calls, with no restart`);
  } finally {
    await pivot.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#700: a looping Executor run is steered, then ended, and the Ticket ends with a failed Report instead of running for ever", OPTIONS, async () => {
  const { dir, ticketId, notes, builtin } = workspace("pivot-executor-loop-");
  const note = writeNotes(notes, 1)[0]!;
  const events: PivotEvent[] = [];
  // Always the same call with the same argument: what a runaway Executor run looks like.
  const exec = scripted((last, index) => (index === 0 || last.role === "toolResult" || last.role === "user" ? call("read", { path: note }) : say("")));
  const pivot = await startPivot({ main: mainThatAnswersInText(), exec, builtin, codingTools: [{ tool: "read" }], env: workDirEnv, messengerless: true, onEvent: (event) => events.push(event) });
  try {
    await pivot.core.receive(consoleTrigger("m1", "loop for ever"));
    await waitForReport(pivot, ticketId, "failed");
    const loopEvents = events.filter((event) => event.kind === "executor-loop-steered" || event.kind === "executor-loop-stopped");
    assert.deepEqual(loopEvents.slice(0, 2), [
      { kind: "executor-loop-steered", tools: ["read"], rounds: EXECUTOR_LOOP_ROUNDS },
      { kind: "executor-loop-stopped", tools: ["read"], rounds: EXECUTOR_LOOP_ROUNDS },
    ], "the same calls were steered at the count and the run ended after as many more");
    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.match(view?.latestReport?.text ?? "", /without reporting/, "the self-check ended the Ticket with a failed Report");
    assert.equal(view?.stage, "open", "a failed Report leaves the Ticket open for a retry");
    assert.equal(
      events.filter((event) => event.kind === "executor-loop-stopped").length,
      3,
      "each run the loop stop ended was nudged once before the third ended the Ticket",
    );
  } finally {
    await pivot.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
