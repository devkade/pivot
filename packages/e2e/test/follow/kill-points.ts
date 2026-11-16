import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { discordPath } from "../recovery/events.ts";
import { CHANNEL_ID, loadDiscordState, PERSON_ID, postWhileDown } from "../recovery/discord-persistent.ts";
import { expectKilled, expectExit, inFreshDir, recoverTwice, REPEATS, runChild } from "../recovery/harness.ts";
import { askFor, FOLLOW_TEXT, HELLO } from "../recovery/scenarios.ts";
import { assertFollow, loadFollow, resumeStarts, type FollowContext, type Kind } from "./assertions.ts";
import { isRecoverTag } from "../recovery/assertions.ts";
import { soakOnly } from "../kill-set.ts";

export interface FollowPoint {
  readonly id: string;
  readonly row: string;
  readonly scenario: string;
  readonly kind: Kind;
  // Absent: the control run, which only has to reach quiescence.
  readonly killAt?: string;
  readonly recoverKills?: readonly string[];
  // Runs between the kill and the first recover (the person posts while Pivot is down).
  readonly whileDown?: (dir: string) => void;
  readonly extra?: (ctx: FollowContext) => void;
}

const inRun = (tag: string): boolean => tag === "run";

function postFollowWhileDown(dir: string): void {
  const state = loadDiscordState(discordPath(dir));
  const ask = state.channels[CHANNEL_ID]!.messages.find((m) => m.author.id === PERSON_ID && m.content === askFor(HELLO.file, HELLO.content));
  assert.ok(ask, "the ask is on the platform");
  postWhileDown(discordPath(dir), ask.id, FOLLOW_TEXT);
}

export const FOLLOW_POINTS: readonly FollowPoint[] = [
  { id: "KF0a", row: "control", scenario: "follow", kind: "resume" },
  {
    id: "KF3",
    row: "CP-D3R",
    scenario: "follow",
    kind: "resume",
    killAt: "deliver.after-commit#1",
    extra: (ctx) => {
      const starts = resumeStarts(ctx);
      assert.equal(starts.length, 1, "the resume Assignment started exactly once across processes");
      assert.ok(isRecoverTag(starts[0]!.tag), "the resumed task started after the restart");
    },
  },
  {
    id: "KF11",
    row: "CP-D3R+CP-U2",
    scenario: "follow",
    kind: "resume",
    killAt: "deliver.after-commit#1",
    recoverKills: ["ticket.after-start-commit#1"],
  },
  { id: "KF12", row: "CP-Z2", scenario: "follow-down", kind: "resume", killAt: "settle.after-seal#1", whileDown: postFollowWhileDown },
];

export const LINK_POINTS: readonly FollowPoint[] = [
  { id: "KF13", row: "CP-A1", scenario: "link", kind: "link", killAt: "deliver.after-commit#1" },
];

export const STOPPED_POINTS: readonly FollowPoint[] = [
];

export function runFollowPoints(title: string, points: readonly FollowPoint[]): void {
  describe(title, { concurrency: 2 }, () => {
    for (const point of points) {
      describe(`${point.id} ${point.scenario} ${point.killAt ?? "no kill"} (${point.row})`, { concurrency: REPEATS, skip: soakOnly(point.id) }, () => {
        for (let repeat = 1; repeat <= REPEATS; repeat++) {
          it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
            await inFreshDir(point.id, undefined, async (dir) => {
              const run = await runChild({ dir, phase: "run", scenario: point.scenario, ...(point.killAt ? { killAt: point.killAt } : {}) });
              if (point.killAt) expectKilled(run, point.killAt);
              else expectExit(run);
              point.whileDown?.(dir);
              for (const [index, killAt] of (point.recoverKills ?? []).entries()) {
                expectKilled(await runChild({ dir, phase: "recover", scenario: point.scenario, killAt, tag: `recover-kill-${index + 1}` }), killAt);
              }
              await recoverTwice(dir, { scenario: point.scenario });
              const ctx = loadFollow(dir);
              assertFollow(ctx, point.kind);
              point.extra?.(ctx);
            });
          });
        }
      });
    }
  });
}
