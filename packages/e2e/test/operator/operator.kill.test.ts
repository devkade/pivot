// SIGKILL layer for the operator server: a client says one message over the socket, the process is killed between the say and
// the answer, and after a restart the same clientMessageId is sent again. Each point is repeated PIVOT_KILL_REPEATS times in a
// fresh directory: the child is killed at the point (leaving its socket file behind), a clean recover finishes, a second
// recover must change nothing, and exactly one Ticket and one answer exist. The operator server is a source with no messenger
// and the Ticket runs on the built-in Executor, so this file is also the SIGKILL layer of the path with no extension at all.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { resultPath } from "../recovery/events.ts";
import { expectExit, expectKilled, REPEATS, runChild } from "../recovery/harness.ts";
import { RESULT_TEXT, socketPath } from "./shared.ts";

const CHILD = new URL("./child.ts", import.meta.url).pathname;

const POINTS = [
  { id: "O1", killAt: "receive.after-commit#1", row: "the Trigger is committed, Main has not run" },
  { id: "O2", killAt: "create.after-commit#1", row: "the Ticket is created, the Executor has not started" },
  { id: "O3", killAt: "exec.call:1", row: "mid-run: the built-in Executor's first model call" },
  { id: "O4", killAt: "report.after-commit#1", row: "the Report is committed, the Ticket is not sealed" },
  { id: "O5", killAt: "quiescent", row: "restart over a completed Ticket and Main's answer" },
] as const;

interface Result {
  readonly stage: string | null;
  readonly outcomeText: string | null;
  readonly pendingReceipts: readonly string[];
  readonly ackReceipt: string | null;
  readonly sealed: boolean;
  readonly workDirExists: boolean;
  readonly main: { readonly triggers: number; readonly created: number; readonly reports: number; readonly results: readonly string[] };
  readonly operator: { readonly said: string | null; readonly ticketsTotal: number; readonly historyTriggers: number; readonly historyAnswers: readonly string[] };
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
  assert.equal(result.operator.said, "duplicate", "the resent clientMessageId was recognised");
  assert.equal(result.operator.ticketsTotal, 1, "exactly one Ticket exists");
  assert.equal(result.operator.historyTriggers, 1, "the operator's message is in the history once");
  assert.deepEqual(result.operator.historyAnswers, [`The result: ${RESULT_TEXT}`], "exactly one answer is in the history");
}

describe("SIGKILL recovery of the operator server (no messenger, built-in Executor)", { concurrency: 5 }, () => {
  for (const point of POINTS) {
    describe(`${point.id} ${point.killAt} (${point.row})`, { concurrency: REPEATS }, () => {
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
          const dir = mkdtempSync(join(tmpdir(), `pivot-kill-${point.id}-`));
          try {
            expectKilled(await runChild({ dir, child: CHILD, phase: "run", scenario: "operator", killAt: point.killAt }), point.killAt);
            assert.ok(lstatSync(socketPath(dir)).isSocket(), "the killed process left its socket file behind");

            const first = await runChild({ dir, child: CHILD, phase: "recover", scenario: "operator", tag: "recover" });
            expectExit(first);
            assert.ok(first.events.some((event) => event.t === "operator.socket" && event.stale), "the restart met the stale socket and replaced it");
            assert.equal(existsSync(socketPath(dir)), false, "a graceful close removed the socket");
            const after = readResult(dir);

            const second = await runChild({ dir, child: CHILD, phase: "recover", scenario: "operator", tag: "recover2" });
            expectExit(second);
            assert.ok(second.events.some((event) => event.t === "operator.socket" && !event.stale), "nothing stale was left by the graceful close");
            assert.equal(readResult(dir), after, "a second recover changed the reads");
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
