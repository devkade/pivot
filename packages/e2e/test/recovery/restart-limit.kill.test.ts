// The restart-limit risk (S2 contract 4.6): a Ticket task cut off `restartLimit` times in a row without committing
// progress ends terminal `faulted`. The limit is forced to 3 so the test needs three kills, not five. The kill point is
// settle.before-seal, which runs in memory between commits. The test measures where the boundary lies instead of
// guessing: the d.ts says both "N times" and "more than N".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ACK_PREFIX, assertInvariants, loadContext } from "./assertions.ts";
import { CHANNEL_ID, PERSON_ID } from "./discord-persistent.ts";
import { discordPath } from "./events.ts";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "./harness.ts";
import { faultReplyFor, HELLO, resultFor } from "./scenarios.ts";
import { soakOnly } from "../kill-set.ts";

const LIMIT = 3;
const POINT = "settle.before-seal#1";
const SCENARIO = "restart-limit";

describe("SIGKILL restart limit", { concurrency: 2 }, () => {
  describe("below the limit the Ticket still completes", { concurrency: REPEATS, skip: soakOnly("RL-below") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
        await inFreshDir("RL-below", undefined, async (dir) => {
          expectKilled(await runChild({ dir, phase: "run", scenario: SCENARIO, killAt: POINT, restartLimit: LIMIT }), POINT);
          for (let kill = 1; kill < LIMIT - 1; kill++) {
            const run = await runChild({ dir, phase: "recover", scenario: SCENARIO, killAt: POINT, restartLimit: LIMIT, tag: `recover-kill-${kill}` });
            expectKilled(run, POINT);
          }
          await recoverTwice(dir, { scenario: SCENARIO, restartLimit: LIMIT });
          assertInvariants(loadContext(dir));
        });
      });
    }
  });

  describe("at the limit the Ticket ends faulted, once, with the person told once", { concurrency: REPEATS, skip: soakOnly("RL-at") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async (t) => {
        await inFreshDir("RL-at", undefined, async (dir) => {
          expectKilled(await runChild({ dir, phase: "run", scenario: SCENARIO, killAt: POINT, restartLimit: LIMIT }), POINT);
          let kills = 1;
          for (;;) {
            assert.ok(kills <= LIMIT + 1, `still killable after ${kills} kills: the Ticket never faulted`);
            const run = await runChild({ dir, phase: "recover", scenario: SCENARIO, killAt: POINT, restartLimit: LIMIT, tag: `recover-kill-${kills}` });
            if (run.signal === "SIGKILL") {
              expectKilled(run, POINT);
              kills += 1;
              continue;
            }
            expectExit(run, 3);
            break;
          }
          t.diagnostic(`faulted after ${kills} kills (restartLimit ${LIMIT})`);
          assert.ok(kills >= LIMIT && kills <= LIMIT + 1, `the Ticket faulted after ${kills} kills; expected ${LIMIT} or ${LIMIT + 1}`);

          const ctx = loadContext(dir);
          const ask = ctx.discord.channels[CHANNEL_ID]!.messages.find((m) => m.author.id === PERSON_ID)!;
          const [ticket] = ctx.result.tickets;
          assert.ok(ticket, "the faulted Ticket is still readable");
          assert.deepEqual(ctx.result.openTickets, [], "a faulted Ticket is out of open-tickets");
          const posted = ctx.discord.channels[ask.id]!.messages.map((m) => m.content);
          assert.equal(posted.filter((text) => text.startsWith(ACK_PREFIX)).length, 1, "one acknowledgement");
          assert.equal(posted.filter((text) => text === resultFor(HELLO.file)).length, 1, "one result message");
          assert.equal(posted.filter((text) => text === faultReplyFor(ticket.ticketId)).length, 1, "Main's reply to the fault note appears once");
          assert.equal(posted.length, 3, `nothing else was posted; thread holds ${JSON.stringify(posted)}`);

          const platform = readFileSync(discordPath(dir), "utf8");
          expectKilled(await runChild({ dir, phase: "recover", scenario: SCENARIO, killAt: "recovery.after-assignments#1", restartLimit: LIMIT, tag: "recover-kill-after" }), "recovery.after-assignments#1");
          const again = await runChild({ dir, phase: "recover", scenario: SCENARIO, restartLimit: LIMIT, tag: "recover2" });
          expectExit(again);
          assert.equal(readFileSync(discordPath(dir), "utf8"), platform, "a further kill and recover changed nothing (I5)");
        });
      });
    }
  });
});
