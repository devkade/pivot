// Ended Tickets are not started again after a kill (I5): CP-T1 a Completed Ticket, CP-T2 an aborted one. CP-T3 (a faulted
// Ticket) is in restart-limit.kill.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACK_PREFIX, assertInvariants, isRecoverTag, loadContext } from "./assertions.ts";
import { CHANNEL_ID, PERSON_ID } from "./discord-persistent.ts";
import { expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "./harness.ts";
import { HELLO, resultFor } from "./scenarios.ts";
import { soakOnly } from "../kill-set.ts";

describe("SIGKILL terminal states at restart", { concurrency: 2 }, () => {
  describe("CP-T1 a Completed Ticket is neither started nor unsealed", { concurrency: REPEATS, skip: soakOnly("CP-T1") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
        await inFreshDir("T1", undefined, async (dir) => {
          expectKilled(await runChild({ dir, phase: "run", scenario: "single", killAt: "quiescent" }), "quiescent");
          await recoverTwice(dir, { scenario: "single" });
          assertInvariants(loadContext(dir), { terminalBeforeRecover: true });
        });
      });
    }
  });

  describe("CP-T2 an aborted Ticket is not started again", { concurrency: REPEATS, skip: soakOnly("CP-T2") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
        await inFreshDir("T2", undefined, async (dir) => {
          expectKilled(await runChild({ dir, phase: "run", scenario: "gated", killAt: "after-abort" }), "after-abort");
          await recoverTwice(dir, { scenario: "gated" });
          const ctx = loadContext(dir);
          const starts = ctx.events.filter((e) => e.t === "extension.start");
          assert.equal(starts.filter((e) => isRecoverTag(e.tag)).length, 0, "extension.start was not called for an aborted Ticket (I5)");
          assert.equal(starts.filter((e) => e.tag === "run").length, 1, "the Assignment was started once before the abort");

          const ask = ctx.discord.channels[CHANNEL_ID]!.messages.find((m) => m.author.id === PERSON_ID)!;
          const posted = ctx.discord.channels[ask.id]!.messages.map((m) => m.content);
          assert.equal(posted.length, 1, `no new message after recovery; thread holds ${JSON.stringify(posted)}`);
          assert.ok(posted[0]!.startsWith(ACK_PREFIX));
          assert.ok(!posted.includes(resultFor(HELLO.file)), "an aborted Ticket has no result");
          assert.equal(ctx.discord.threadCreates.length, 1);
          assert.deepEqual(ctx.result.pendingReceipts, []);
          assert.deepEqual(ctx.result.openTickets, [], "an aborted Ticket is not open");
        });
      });
    }
  });
});
