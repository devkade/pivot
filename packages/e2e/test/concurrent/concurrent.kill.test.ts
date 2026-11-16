// S3 SIGKILL layer (contract section 3.4, KC1 to KC5): several Tickets open in one SQLite-backed process, a kill at an
// exact program point, a clean recover and a second recover that must change nothing.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertInvariants, loadContext } from "../recovery/assertions.ts";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "../recovery/harness.ts";
import { FIVE, HELLO, WORLD } from "../recovery/scenarios.ts";
import { assertMixed, assertWorkFiles } from "./assertions.ts";
import { soakOnly } from "../kill-set.ts";

const TWO = [HELLO, WORLD];

interface Point {
  readonly id: string;
  readonly scenario: string;
  readonly killAt?: string;
  readonly check: (dir: string) => void;
}

const POINTS: readonly Point[] = [
  {
    id: "KC1 two Tickets complete in their own threads",
    scenario: "two",
    check: (dir) => {
      const ctx = loadContext(dir);
      assertInvariants(ctx, { asks: TWO });
      assertWorkFiles(ctx, TWO);
    },
  },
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
  {
    id: "KC3 five Tickets, killed at the third start commit",
    scenario: "five",
    killAt: "ticket.after-start-commit#3",
    check: (dir) => {
      const ctx = loadContext(dir);
      assertInvariants(ctx, { asks: FIVE });
      assertWorkFiles(ctx, FIVE);
    },
  },
  {
    id: "KC4 five Tickets, killed after the second Report commit",
    scenario: "five",
    killAt: "report.after-commit#2",
    check: (dir) => {
      const ctx = loadContext(dir);
      assertInvariants(ctx, { asks: FIVE });
      assertWorkFiles(ctx, FIVE);
    },
  },
  {
    id: "KC5 an aborted Ticket stays stopped and its neighbour completes",
    scenario: "two-abort",
    killAt: "after-abort",
    check: (dir) => assertMixed(loadContext(dir), HELLO, WORLD),
  },
];

describe("SIGKILL with concurrent Tickets", { concurrency: 2 }, () => {
  for (const point of POINTS) {
    describe(point.id, { concurrency: REPEATS, skip: soakOnly(point.id.split(" ")[0]!) }, () => {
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
