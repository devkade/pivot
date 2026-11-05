// SIGKILL layer for the path with no plugin at all: a Trigger from a source without a messenger, a Ticket on the built-in
// Executor, a report, and Main's answer in text. Each point is repeated PIVOT_KILL_REPEATS times in a fresh directory: the
// child is killed at the point, a clean recover finishes, a second recover must change nothing, and the invariants hold.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { resultPath } from "../recovery/events.ts";
import { expectExit, expectKilled, REPEATS, runChild } from "../recovery/harness.ts";
import { RESULT_TEXT } from "./shared.ts";

const CHILD = new URL("./child.ts", import.meta.url).pathname;

const POINTS = [
  { id: "B1", killAt: "receive.after-commit#1", row: "the Trigger is committed, Main has not run" },
  { id: "B2", killAt: "create.after-commit#1", row: "the Ticket is created, the Executor has not started" },
  { id: "B3", killAt: "exec.call:1", row: "mid-run: the built-in Executor's first model call" },
  { id: "B4", killAt: "report.after-commit#1", row: "the Report is committed, the Ticket is not sealed" },
  { id: "B5", killAt: "quiescent", row: "restart over a completed, sealed Ticket" },
] as const;

interface Result {
  readonly stage: string | null;
  readonly outcomeText: string | null;
  readonly pendingReceipts: readonly string[];
  readonly ackReceipt: string | null;
  readonly sealed: boolean;
  readonly workDirExists: boolean;
  readonly main: { readonly triggers: number; readonly created: number; readonly reports: number; readonly results: readonly string[] };
}

const readResult = (dir: string): string => readFileSync(resultPath(dir), "utf8");

function assertInvariants(result: Result): void {
  assert.equal(result.stage, "completed", "the Ticket completed");
  assert.equal(result.outcomeText, RESULT_TEXT);
  assert.equal(result.sealed, true, "the Executor conversation is sealed");
  assert.equal(result.workDirExists, true, "the host's ExecutionEnv mapping made the Ticket's work directory");
  assert.deepEqual(result.pendingReceipts, [], "no Receipt is pending");
  assert.equal(result.ackReceipt, null, "no ack Receipt exists");
  assert.equal(result.main.triggers, 1, "the Trigger reached Main once");
  assert.equal(result.main.created, 1, "the Ticket's creation is one entry in the Main conversation");
  assert.equal(result.main.reports, 1, "the Report reached Main once");
  assert.deepEqual(result.main.results, [`The result: ${RESULT_TEXT}`], "Main answered in text exactly once");
}

describe("SIGKILL recovery with no plugin at all (built-in Executor, no messenger)", { concurrency: 5 }, () => {
  for (const point of POINTS) {
    describe(`${point.id} ${point.killAt} (${point.row})`, { concurrency: REPEATS }, () => {
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
          const dir = mkdtempSync(join(tmpdir(), `pivot-kill-${point.id}-`));
          try {
            expectKilled(await runChild({ dir, child: CHILD, phase: "run", scenario: "builtin", killAt: point.killAt }), point.killAt);
            const first = await runChild({ dir, child: CHILD, phase: "recover", scenario: "builtin", tag: "recover" });
            expectExit(first);
            const after = readResult(dir);
            const second = await runChild({ dir, child: CHILD, phase: "recover", scenario: "builtin", tag: "recover2" });
            expectExit(second);
            assert.equal(readResult(dir), after, "a second recover changed the core's reads");
            assertInvariants(JSON.parse(after) as Result);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`${message}\n(kept ${dir}: child logs, events.jsonl, pivot.sqlite)`, { cause: error });
          }
          rmSync(dir, { recursive: true, force: true });
        });
      }
    });
  }
});
