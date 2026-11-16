// S2 SIGKILL layer: every kill point of the contract's table (section 4.3), each repeated PIVOT_KILL_REPEATS times in a
// fresh directory. One run: child killed at the point; (optional) more kills in recover processes; a clean recover; a
// second recover that must change nothing; then the common and point-specific assertions.
import { describe, it } from "node:test";
import { assertInvariants, loadContext } from "./assertions.ts";
import { expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "./harness.ts";
import { KILL_POINTS, pointContext } from "./kill-points.ts";
import { soakOnly } from "../kill-set.ts";

describe("SIGKILL recovery at every kill point", { concurrency: 8 }, () => {
  for (const point of KILL_POINTS) {
    describe(`${point.id} ${point.killAt} (${point.row})`, { concurrency: REPEATS, skip: soakOnly(point.id) }, () => {
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
          const options = point.nonceWindowMs !== undefined ? { nonceWindowMs: point.nonceWindowMs } : undefined;
          await inFreshDir(point.id, options, async (dir) => {
            expectKilled(await runChild({ dir, phase: "run", scenario: point.scenario, killAt: point.killAt }), point.killAt);
            for (const [index, killAt] of (point.recoverKills ?? []).entries()) {
              const run = await runChild({ dir, phase: "recover", scenario: point.scenario, killAt, tag: `recover-kill-${index + 1}` });
              expectKilled(run, killAt);
            }
            await recoverTwice(dir, { scenario: point.scenario });
            const ctx = loadContext(dir);
            assertInvariants(ctx, point.invariants);
            point.extra?.(pointContext(ctx, point.invariants));
          });
        });
      }
    });
  }
});
