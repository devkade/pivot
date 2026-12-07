import { describe, it } from "node:test";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "../recovery/harness.ts";
import { assertAttention, loadAttention, type AttentionContext, type Kind } from "./assertions.ts";
import { releaseOnly } from "../kill-set.ts";

export interface AttentionPoint {
  readonly id: string;
  readonly row: string;
  readonly scenario: string;
  readonly kind: Kind;
  // Absent: the control run, which only has to reach quiescence.
  readonly killAt?: string;
  readonly recoverKills?: readonly string[];
  readonly extra?: (ctx: AttentionContext) => void;
}

export const ATTENTION_POINTS: readonly AttentionPoint[] = [
  { id: "KA0a", row: "control", scenario: "ask", kind: "ask" },
  { id: "KA1", row: "report before commit", scenario: "ask", kind: "ask", killAt: "report.before-commit#1" },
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
      describe(`${point.id} ${point.scenario} ${point.killAt ?? "no kill"} (${point.row})`, { concurrency: REPEATS, skip: releaseOnly(point.id) }, () => {
        for (let repeat = 1; repeat <= REPEATS; repeat++) {
          it(`repeat ${repeat}`, { timeout: 600_000 }, async () => {
            await inFreshDir(point.id, undefined, async (dir) => {
              const run = await runChild({ dir, phase: "run", scenario: point.scenario, ...(point.killAt ? { killAt: point.killAt } : {}) });
              if (point.killAt) expectKilled(run, point.killAt);
              else expectExit(run);
              for (const [index, killAt] of (point.recoverKills ?? []).entries()) {
                expectKilled(await runChild({ dir, phase: "recover", scenario: point.scenario, killAt, tag: `recover-kill-${index + 1}` }), killAt);
              }
              await recoverTwice(dir, { scenario: point.scenario });
              const ctx = loadAttention(dir);
              assertAttention(ctx, point.kind);
              point.extra?.(ctx);
            });
          });
        }
      });
    }
  });
}
