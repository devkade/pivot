// History catch-up (CP-D1 to CP-D4): messages posted while Pivot was down, a dropped gateway, a rejected receive, and a
// first start over a channel that already has history.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertInvariants, callsIn, findAsk, loadContext } from "./assertions.ts";
import { CHANNEL_ID, loadDiscordState, OLD_PERSON_ID, postWhileDown } from "./discord-persistent.ts";
import { discordPath } from "./events.ts";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "./harness.ts";
import { askFor, HELLO, NOTE_ONE, NOTE_TWO, SOURCE, WORLD } from "./scenarios.ts";
import { soakOnly } from "../kill-set.ts";

const refOf = (id: string): string => `${SOURCE.entry}:${id}`;

describe("SIGKILL catch-up", { concurrency: 4 }, () => {
  describe("CP-D1 messages posted while Pivot was down", { concurrency: REPEATS, skip: soakOnly("CP-D1") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
        await inFreshDir("D1", undefined, async (dir) => {
          const killAt = "create.after-commit#1";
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

  describe("CP-D2 a gateway that drops and reconnects without a crash", { concurrency: REPEATS, skip: soakOnly("CP-D2") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
        await inFreshDir("D2", undefined, async (dir) => {
          expectExit(await runChild({ dir, phase: "run", scenario: "gateway-drop" }));
          await recoverTwice(dir, { scenario: "gateway-drop" });
          const ctx = loadContext(dir);
          assertInvariants(ctx);
          const reads = callsIn(ctx, (tag) => tag === "run").filter((c) => c.kind === "history" && c.channelId === CHANNEL_ID);
          assert.equal(reads.length, 2, "the channel was read once at start and once after the reconnect");
        });
      });
    }
  });

  describe("CP-D3 a rejected receive is retried before anything later", { concurrency: REPEATS, skip: soakOnly("CP-D3") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
        await inFreshDir("D3", undefined, async (dir) => {
          expectExit(await runChild({ dir, phase: "run", scenario: "receive-fails-once" }));
          await recoverTwice(dir, { scenario: "receive-fails-once" });
          const ctx = loadContext(dir);
          const posted = ctx.discord.channels[CHANNEL_ID]!.messages;
          const one = posted.find((m) => m.content === NOTE_ONE)!;
          const two = posted.find((m) => m.content === NOTE_TWO)!;
          const refs = ctx.events.flatMap((e) => (e.t === "main.call" ? [e.triggers] : []));
          const seen = refs.findLast((triggers) => triggers.includes(refOf(two.id)))!;
          assert.ok(seen.includes(refOf(one.id)), "Main saw the first note before or together with the second");
          assert.ok(seen.indexOf(refOf(one.id)) < seen.indexOf(refOf(two.id)), "the rejected message came first: the cursor never skipped over it");
          for (const triggers of refs) assert.equal(new Set(triggers).size, triggers.length, "no Trigger reached Main twice");
          assert.equal(ctx.result.tickets.length, 0);
          assert.deepEqual(Object.values(ctx.result.dispositionKindByTriggerId), ["main-session", "main-session"]);
          assert.equal(ctx.discord.threadCreates.length, 0);
        });
      });
    }
  });

  describe("CP-D4 the first start seeds the channel and does not ingest older history", { concurrency: REPEATS, skip: soakOnly("CP-D4") }, () => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
        const history = [askFor("old.txt", "zz"), "an older note"];
        await inFreshDir("D4", { history }, async (dir) => {
          expectExit(await runChild({ dir, phase: "run", scenario: "gateway-drop" }));
          await recoverTwice(dir, { scenario: "gateway-drop" });
          const ctx = loadContext(dir);
          assertInvariants(ctx);
          const old = ctx.discord.channels[CHANNEL_ID]!.messages.filter((m) => m.author.id === OLD_PERSON_ID);
          assert.equal(old.length, history.length);
          const shown = new Set(ctx.events.flatMap((e) => (e.t === "main.call" ? e.triggers : [])));
          for (const message of old) {
            assert.ok(!shown.has(refOf(message.id)), `history message ${message.id} was ingested`);
            assert.equal(ctx.discord.channels[message.id], undefined, "no thread was opened for history");
          }
        });
      });
    }
  });
});
