import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "../recovery/harness.ts";
import { assertCompactStory, assertNoDuplicates, compactedEvents, healthEvents, loadCompaction, type CompactionContext } from "./assertions.ts";
import { soakOnly } from "../kill-set.ts";

const RESTART_LIMIT = 1;

export interface CompactionPoint {
  readonly id: string;
  readonly row: string;
  readonly scenario: "compact" | "compact-limit";
  // Absent: the control run, which only has to reach quiescence.
  readonly killAt?: string;
  // Armed again on this many recover opens before the clean recover (K4).
  readonly reopenKills?: number;
  readonly restartLimit?: number;
  readonly check: (ctx: CompactionContext) => void;
}

const story = (ctx: CompactionContext): void => {
  assertCompactStory(ctx);
  assertNoDuplicates(ctx);
};

export const COMPACTION_POINTS: readonly CompactionPoint[] = [
  { id: "K0", row: "control", scenario: "compact", check: story },
  { id: "K1", row: "before summary", scenario: "compact", killAt: "compaction.before-summary#1", check: story },
  { id: "K2", row: "after summary", scenario: "compact", killAt: "compaction.after-summary#1", check: story },
  {
    id: "K3",
    row: "summary placed",
    scenario: "compact",
    killAt: "compacted",
    check: (ctx) => {
      story(ctx);
      assert.ok(compactedEvents(ctx).every((e) => e.compactions === 1), "no further compaction for the same overflow");
    },
  },
  {
    id: "K4",
    row: "before summary on every open",
    scenario: "compact-limit",
    killAt: "compaction.before-summary#1",
    reopenKills: RESTART_LIMIT,
    restartLimit: RESTART_LIMIT,
    check: (ctx) => {
      const opened = healthEvents(ctx).filter((e) => e.at === "open" && e.tag === "recover");
      assert.deepEqual(opened.map((e) => e.status), ["degraded"], "the clean open reads core/main-compaction degraded");
      assert.equal(ctx.compaction.compactions, 1, "the next Trigger compacted");
      assert.equal(ctx.compaction.health.status, "ok", "the entry is ok after that compaction");
      assertNoDuplicates(ctx);
    },
  },
];

export function runCompactionPoints(title: string, points: readonly CompactionPoint[]): void {
  describe(title, { concurrency: 2 }, () => {
    for (const point of points) {
      describe(`${point.id} ${point.killAt ?? "no kill"} (${point.row})`, { concurrency: REPEATS, skip: soakOnly(point.id) }, () => {
        for (let repeat = 1; repeat <= REPEATS; repeat++) {
          it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
            await inFreshDir(point.id, undefined, async (dir) => {
              const limit = point.restartLimit === undefined ? {} : { restartLimit: point.restartLimit };
              const scenario = point.scenario;
              const run = await runChild({ dir, phase: "run", scenario, ...limit, ...(point.killAt ? { killAt: point.killAt } : {}) });
              if (point.killAt) expectKilled(run, point.killAt);
              else expectExit(run);
              for (let open = 1; open <= (point.reopenKills ?? 0); open++) {
                const killAt = point.killAt!;
                expectKilled(await runChild({ dir, phase: "recover", scenario, ...limit, killAt, tag: `reopen-kill-${open}` }), killAt);
              }
              await recoverTwice(dir, { scenario, ...limit });
              point.check(loadCompaction(dir));
            });
          });
        }
      });
    }
  });
}
