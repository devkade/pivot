// Kills chained across opens on one Ticket, never more than the default restart limit (5) minus one in a row: the run
// is killed, then three recovers are each killed at a different point, then a clean recover. On odd repeats the two
// middle kill points swap places.
import { describe, it } from "node:test";
import { assertInvariants, loadContext } from "./assertions.ts";
import { expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "./harness.ts";
import { soakOnly } from "../kill-set.ts";

const CHAIN = ["create.after-commit#1", "outbox.after-send#1", "exec.after-submit#1", "report.after-commit#1"] as const;
const SWAPPED = [CHAIN[0], CHAIN[2], CHAIN[1], CHAIN[3]] as const;
const SCENARIO = "single";

describe("SIGKILL cascade: kills chained across opens", { concurrency: REPEATS, skip: soakOnly("cascade") }, () => {
  for (let repeat = 1; repeat <= REPEATS; repeat++) {
    const chain = repeat % 2 === 1 ? SWAPPED : CHAIN;
    it(`repeat ${repeat}: ${chain.join(" > ")}`, { timeout: 600_000 }, async () => {
      await inFreshDir("cascade", undefined, async (dir) => {
        const last = chain.length - 1;
        // The Executor model hangs in every process but the one meant to reach the Report, so no kill point is skipped
        // by a run that finished early.
        expectKilled(await runChild({ dir, phase: "run", scenario: SCENARIO, killAt: chain[0], holdExec: true }), chain[0]);
        for (let index = 1; index <= last; index++) {
          const killAt = chain[index]!;
          const run = await runChild({ dir, phase: "recover", scenario: SCENARIO, killAt, tag: `recover-kill-${index}`, holdExec: index < last });
          expectKilled(run, killAt);
        }
        await recoverTwice(dir, { scenario: SCENARIO });
        assertInvariants(loadContext(dir));
      });
    });
  }
});
