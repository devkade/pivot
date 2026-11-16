import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHANNEL_ID, loadDiscordState, PERSON_ID, postWhileDown } from "../recovery/discord-persistent.ts";
import { discordPath } from "../recovery/events.ts";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "../recovery/harness.ts";
import { ANSWER_TEXT, askFor, HELLO } from "../recovery/scenarios.ts";
import { assertAttention, loadAttention, relaysOf, type AttentionContext, type Kind, type Mode } from "./assertions.ts";
import { soakOnly } from "../kill-set.ts";

export interface AttentionPoint {
  readonly id: string;
  readonly row: string;
  readonly scenario: string;
  readonly kind: Kind;
  readonly mode?: Mode;
  // Absent: the control run, which only has to reach quiescence.
  readonly killAt?: string;
  readonly recoverKills?: readonly string[];
  // Runs between the kill and the first recover (the person posts while Pivot is down).
  readonly whileDown?: (dir: string) => void;
  readonly extra?: (ctx: AttentionContext) => void;
}

function postAnswerWhileDown(dir: string): void {
  const state = loadDiscordState(discordPath(dir));
  const ask = state.channels[CHANNEL_ID]!.messages.find((m) => m.author.id === PERSON_ID && m.content === askFor(HELLO.file, HELLO.content));
  assert.ok(ask, "the ask is on the platform");
  postWhileDown(discordPath(dir), ask.id, ANSWER_TEXT);
}

const answerKeys = (ctx: AttentionContext): string[] => [
  ...new Set(ctx.followEvents.flatMap((e) => (e.t === "deliver" ? [e.key] : []))),
];

export const ATTENTION_POINTS: readonly AttentionPoint[] = [
  { id: "KA0a", row: "control", scenario: "ask", kind: "ask" },
  { id: "KA0b", row: "control", scenario: "block", kind: "block" },
  { id: "KA1", row: "report before commit", scenario: "ask", kind: "ask", killAt: "report.before-commit#1" },
  {
    id: "KA2",
    row: "report after attention commit",
    scenario: "ask",
    kind: "ask",
    killAt: "report.after-attention-commit#1",
    extra: (ctx) => assert.equal(relaysOf(ctx).filter((r) => r.opened.length > 0).length, 1, "the replayed report relayed no second question"),
  },
  {
    id: "KA3",
    row: "report after attention commit",
    scenario: "block",
    kind: "block",
    killAt: "report.after-attention-commit#1",
    extra: (ctx) => assert.equal(relaysOf(ctx).filter((r) => r.status === "blocked").length, 1, "blocked was relayed once"),
  },
  { id: "KA4", row: "quiescent while attention", scenario: "ask", kind: "ask", mode: "waiting", killAt: "quiescent" },
  { id: "KA5", row: "quiescent while blocked", scenario: "block", kind: "block", mode: "waiting", killAt: "quiescent" },
  { id: "KA6", row: "deliver before commit", scenario: "ask", kind: "ask", killAt: "deliver.before-commit#1" },
  { id: "KA7", row: "deliver after commit", scenario: "ask", kind: "ask", killAt: "deliver.after-commit#1" },
  {
    id: "KA8",
    row: "deliver after handoff",
    scenario: "block",
    kind: "block",
    killAt: "deliver.after-handoff#1",
    extra: (ctx) => assert.equal(answerKeys(ctx).length, 1, `the answer was submitted under one key; saw ${answerKeys(ctx)}`),
  },
  { id: "KA9", row: "answer submit", scenario: "ask", kind: "ask", killAt: "exec.after-submit#2" },
  {
    id: "KA10",
    row: "answer posted while down",
    scenario: "ask-down",
    kind: "ask",
    killAt: "quiescent",
    whileDown: postAnswerWhileDown,
  },
  {
    id: "KA11",
    row: "cascade",
    scenario: "block",
    kind: "block",
    killAt: "deliver.after-commit#1",
    recoverKills: ["recovery.after-assignments#1"],
  },
];

export function runAttentionPoints(title: string, points: readonly AttentionPoint[]): void {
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
              const ctx = loadAttention(dir);
              assertAttention(ctx, point.kind, point.mode ?? "resolved");
              point.extra?.(ctx);
            });
          });
        }
      });
    }
  });
}
