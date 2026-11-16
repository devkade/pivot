// SIGKILL layer for several Executors: the core's built-in one (the default) and a fake external one. The Ticket is created on
// the external one, which gives no agent profile. Each point is repeated PIVOT_KILL_REPEATS times in a fresh directory: the
// child is killed at the point, a clean recover drives the rest (start, deliver, stop), a second recover must change nothing,
// and the invariants hold: every call reached the external Executor, none the default.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { readEvents, resultPath } from "../recovery/events.ts";
import { expectExit, expectKilled, REPEATS, runChild } from "../recovery/harness.ts";
import { FIRST_TRIGGER, PROGRESS_TEXT, SECOND_TRIGGER, SOURCE } from "./shared.ts";
import { soakOnly } from "../kill-set.ts";

const CHILD = new URL("./child.ts", import.meta.url).pathname;

const POINTS = [
  { id: "X1", killAt: "create.after-commit#1", row: "create: the Ticket is created on the external Executor, nothing started" },
  { id: "X2", killAt: "ext.start#1", row: "mid-run: the external Executor was started and has not reported" },
  { id: "X3", killAt: "ext.deliver#1", row: "deliver: the external Executor took the delivery" },
  { id: "X4", killAt: "deliver.after-commit#1", row: "deliver: committed, not yet handed to the Executor" },
  { id: "X5", killAt: "stop.after-intent-commit#1", row: "stop: the intent is committed, the Executor is not told" },
  { id: "X6", killAt: "ext.stop#1", row: "stop: the external Executor was told to stop" },
  { id: "X7", killAt: "quiescent", row: "restart over a stopped Ticket" },
] as const;

interface Result {
  readonly ticketId: string;
  readonly stage: string | null;
  readonly pendingReceipts: readonly string[];
  readonly ackReceipt: string | null;
  readonly workDirExists: boolean;
  readonly main: { readonly triggers: number; readonly triggerRefs: readonly string[]; readonly created: number; readonly reports: number };
  readonly external: {
    readonly tickets: readonly string[];
    readonly started: readonly number[];
    readonly delivered: readonly string[];
    readonly stopped: boolean;
    readonly reported: readonly number[];
  };
}

const readResult = (dir: string): string => readFileSync(resultPath(dir), "utf8");

function assertInvariants(dir: string, result: Result): void {
  assert.equal(result.stage, "stopped", "the Ticket was stopped");
  assert.deepEqual(result.external.tickets, [result.ticketId], "every call into the external Executor was for this Ticket");
  assert.deepEqual(result.external.started, [1], "the external Executor was started for Assignment 1");
  assert.equal(result.external.delivered.length, 1, "the delivery reached the external Executor once");
  assert.match(result.external.delivered[0]!, /^trigger:/, "under the delivery key of the second Trigger");
  assert.equal(result.external.stopped, true, "the stop reached the external Executor");
  assert.deepEqual(result.external.reported, [1], "the external Executor reported itself");

  assert.deepEqual(
    readEvents(dir).filter((event) => event.t === "exec.call"),
    [],
    "the default (built-in) Executor's model was never called, in any process",
  );
  // P7: the core makes one work directory per Ticket for every Executor, so its presence is not evidence the
  // built-in Executor ran; the empty exec.call list above is.
  assert.equal(result.workDirExists, true, "the core made the Ticket's work directory");
  assert.deepEqual(result.pendingReceipts, [], "no Receipt is pending");
  assert.equal(result.ackReceipt, null, "no ack Receipt exists");
  // A stop relays nothing new, matching
  // today's Pivot. Both Triggers reach Main once each, from their own ordinary relays.
  assert.equal(result.main.triggers, 2, "both Triggers reached Main once; the stop adds nothing");
  const ref = (triggerId: string) => `${SOURCE.entry}:${triggerId}`;
  assert.deepEqual(result.main.triggerRefs, [ref(FIRST_TRIGGER), ref(SECOND_TRIGGER)], "one card per Trigger, in order, no release card");
  assert.equal(result.main.created, 1, "the Ticket's creation is one entry in the Main conversation");
  assert.equal(result.main.reports, 1, `the external Executor's report ("${PROGRESS_TEXT}") reached Main once`);
}

describe("SIGKILL recovery with two Executors (built-in default, Ticket on the external one)", { concurrency: 5 }, () => {
  for (const point of POINTS) {
    describe(`${point.id} ${point.killAt} (${point.row})`, { concurrency: REPEATS, skip: soakOnly(point.id) }, () => {
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
          const dir = mkdtempSync(join(tmpdir(), `pivot-kill-${point.id}-`));
          try {
            expectKilled(await runChild({ dir, child: CHILD, phase: "run", scenario: "executors", killAt: point.killAt }), point.killAt);
            expectExit(await runChild({ dir, child: CHILD, phase: "recover", scenario: "executors", tag: "recover" }));
            const after = readResult(dir);
            expectExit(await runChild({ dir, child: CHILD, phase: "recover", scenario: "executors", tag: "recover2" }));
            assert.equal(readResult(dir), after, "a second recover changed the core's reads");
            assertInvariants(dir, JSON.parse(after) as Result);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`${message}\n(kept ${dir}: child logs, events.jsonl, external.jsonl, pivot.sqlite)`, { cause: error });
          }
          rmSync(dir, { recursive: true, force: true });
        });
      }
    });
  }
});
