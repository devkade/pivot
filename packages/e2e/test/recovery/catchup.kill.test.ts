// History catch-up (CP-D1): messages posted while Pivot was down.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertInvariants, findAsk, loadContext } from "./assertions.ts";
import { CHANNEL_ID, loadDiscordState, postWhileDown } from "./discord-persistent.ts";
import { discordPath } from "./events.ts";
import { expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "./harness.ts";
import { askFor, HELLO, SOURCE, WORLD } from "./scenarios.ts";
import { releaseOnly } from "../kill-set.ts";

const refOf = (id: string): string => `${SOURCE.entry}:${id}`;

describe("SIGKILL catch-up", { concurrency: 4 }, () => {
  describe("CP-D1 messages posted while Pivot was down", { concurrency: REPEATS, skip: releaseOnly("CP-D1") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
        await inFreshDir("D1", undefined, async (dir) => {
          // A person can only post while down in a thread that Discord has already created.
          const killAt = "create.after-open-thread#1";
          expectKilled(await runChild({ dir, phase: "run", scenario: "single", killAt }), killAt);
          const first = findAsk(loadDiscordState(discordPath(dir)), HELLO);
          const followUp = postWhileDown(discordPath(dir), first.id, "Please keep the file exactly as it is.");
          postWhileDown(discordPath(dir), CHANNEL_ID, askFor(WORLD.file, WORLD.content));
          await recoverTwice(dir, { scenario: "single" });
          const ctx = loadContext(dir);
          assertInvariants(ctx, { asks: [HELLO, WORLD] });
          const relays = ctx.events.flatMap((e) => (e.t === "main.call" ? e.triggers : [])).filter((ref) => ref === refOf(followUp.id));
          assert.ok(relays.length > 0, "the follow-up posted in the Ticket thread while down reached Main");
        });
      });
    }
  });

});
