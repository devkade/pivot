// S3 SIGKILL layer (contract section 3.4): several Tickets open in one SQLite-backed process, a kill at an exact
// program point, a clean recover and a second recover that must change nothing. Only KC2 remains here; the other rows
// of the table are covered by packages/core/test crashing at the same point in the same story.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertInvariants, loadContext } from "../recovery/assertions.ts";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "../recovery/harness.ts";
import { HELLO, WORLD } from "../recovery/scenarios.ts";
import { assertWorkFiles } from "./assertions.ts";
import { releaseOnly } from "../kill-set.ts";

const TWO = [HELLO, WORLD];

interface Point {
  readonly id: string;
  readonly scenario: string;
  readonly killAt?: string;
  readonly check: (dir: string) => void;
}

const POINTS: readonly Point[] = [
  {
    id: "KC2 killed with both Tickets mid-run",
    scenario: "two-hold-world",
    killAt: "exec.call:3",
    check: (dir) => {
      const ctx = loadContext(dir);
      const run = ctx.events.filter((e) => e.tag === "run");
      assert.equal(new Set(run.flatMap((e) => (e.t === "extension.start" ? [e.ticketId] : []))).size, 2, "both Tickets were started before the kill");
      assertInvariants(ctx, { asks: TWO });
      assertWorkFiles(ctx, TWO);
    },
  },
];

describe("SIGKILL with concurrent Tickets", { concurrency: 2 }, () => {
  for (const point of POINTS) {
    describe(point.id, { concurrency: REPEATS, skip: releaseOnly(point.id.split(" ")[0]!) }, () => {
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
          await inFreshDir("KC", undefined, async (dir) => {
            const run = await runChild({ dir, phase: "run", scenario: point.scenario, ...(point.killAt ? { killAt: point.killAt } : {}) });
            if (point.killAt) expectKilled(run, point.killAt);
            else expectExit(run);
            await recoverTwice(dir, { scenario: point.scenario });
            point.check(dir);
          });
        });
      }
    });
  }
});
