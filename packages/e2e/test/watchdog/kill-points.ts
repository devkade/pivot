import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "./harness.ts";
import { assertWatchdog, loadWatchdog, receivesOf, stalledId, type Scenario, type WatchdogContext } from "./assertions.ts";
import { soakOnly } from "../kill-set.ts";

// Section 4.3 of the S7 contract as data. `killAt` is the run phase's kill; `recoverKills` are further kills, one per
// recover process, before the clean recover. Absent `killAt`: the control run, which only has to reach quiescence.
export interface WatchdogPoint {
  readonly id: string;
  readonly row: string;
  readonly scenario: Scenario;
  readonly killAt?: string;
  readonly recoverKills?: readonly string[];
  readonly extra?: (ctx: WatchdogContext) => void;
}

const inRun = (tag: string): boolean => tag === "run";
const inRecover = (tag: string): boolean => tag.startsWith("recover");

const neverReachedCore = (ctx: WatchdogContext): void =>
  assert.equal(receivesOf(ctx, stalledId(ctx), inRun).length, 0, "the first raise never reached the core");

const reRaiseIsDuplicate = (ctx: WatchdogContext): void => {
  const again = receivesOf(ctx, stalledId(ctx), inRecover);
  assert.ok(again.length > 0, "the recover raised the finding again");
  assert.ok(
    again.every((e) => e.result === "duplicate"),
    `the core answered every re-raise as a duplicate: ${again.map((e) => e.result)}`,
  );
};

export const WATCHDOG_POINTS: readonly WatchdogPoint[] = [
  { id: "W0", row: "control", scenario: "stalled" },
  { id: "W1", row: "before raise", scenario: "stalled", killAt: "watchdog.before-raise#1", extra: neverReachedCore },
  { id: "W2", row: "after raise", scenario: "stalled", killAt: "watchdog.after-raise#1", extra: reRaiseIsDuplicate },
  { id: "W3", row: "receive after commit", scenario: "stalled", killAt: "receive.after-commit#2", extra: reRaiseIsDuplicate },
  { id: "W4", row: "reply after receipt commit", scenario: "stalled", killAt: "reply.after-receipt-commit#1" },
  { id: "W5", row: "outbox after send", scenario: "stalled", killAt: "outbox.after-send#2" },
  {
    id: "W6",
    row: "cascade",
    scenario: "stalled",
    killAt: "watchdog.before-raise#1",
    recoverKills: ["watchdog.after-raise#1"],
  },
  { id: "W7", row: "stable id from the Report time", scenario: "progress", killAt: "watchdog.after-raise#1", extra: reRaiseIsDuplicate },
];

export function runWatchdogPoints(title: string, points: readonly WatchdogPoint[]): void {
  describe(title, { concurrency: 2 }, () => {
    for (const point of points) {
      describe(`${point.id} ${point.scenario} ${point.killAt ?? "no kill"} (${point.row})`, { concurrency: REPEATS, skip: soakOnly(point.id) }, () => {
        for (let repeat = 1; repeat <= REPEATS; repeat++) {
          it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
            await inFreshDir(point.id, undefined, async (dir) => {
              const run = await runChild({ dir, phase: "run", scenario: point.scenario, ...(point.killAt ? { killAt: point.killAt } : {}) });
              if (point.killAt) expectKilled(run, point.killAt);
              else expectExit(run);
              for (const [index, killAt] of (point.recoverKills ?? []).entries()) {
                expectKilled(await runChild({ dir, phase: "recover", scenario: point.scenario, killAt, tag: `recover-kill-${index + 1}` }), killAt);
              }
              await recoverTwice(dir, point.scenario);
              const ctx = loadWatchdog(dir);
              assertWatchdog(ctx, point.scenario);
              point.extra?.(ctx);
            });
          });
        }
      });
    }
  });
}
