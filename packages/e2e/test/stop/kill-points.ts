import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { discordPath } from "../recovery/events.ts";
import { CHANNEL_ID, loadDiscordState, PERSON_ID, postWhileDown } from "../recovery/discord-persistent.ts";
import { expectExit, expectKilled, inFreshDir, recoverTwice, REPEATS, runChild } from "../recovery/harness.ts";
import { askFor, HELLO, STOP_TEXT, WORLD } from "../recovery/scenarios.ts";
import { assertAskAfterStop, assertRetry, assertStop, loadStop, type RetryExpectation, type StopContext, type StopExpectation } from "./assertions.ts";
import { soakOnly } from "../kill-set.ts";

export interface StopPoint {
  readonly id: string;
  readonly row: string;
  readonly scenario: string;
  // Absent: the control run, which only has to reach quiescence.
  readonly killAt?: string;
  readonly recoverKills?: readonly string[];
  // Runs between the kill and the first recover (the person posts while Pivot is down).
  readonly whileDown?: (dir: string) => void;
  readonly check: (ctx: StopContext) => void;
  // Runs after the two clean recovers and their assertions.
  readonly after?: (dir: string) => Promise<void>;
}

const helloAsk = (dir: string) => {
  const ask = loadDiscordState(discordPath(dir)).channels[CHANNEL_ID]!.messages.find(
    (m) => m.author.id === PERSON_ID && m.content === askFor(HELLO.file, HELLO.content),
  );
  assert.ok(ask, "the ask is on the platform");
  return ask;
};

const stopWhileDown = (dir: string): void => {
  postWhileDown(discordPath(dir), helloAsk(dir).id, STOP_TEXT);
};

// KS6: after the stop completed and two recovers changed nothing, the person writes a new ask in the stopped Ticket's thread.
async function askAfterStop(dir: string): Promise<void> {
  const text = askFor(WORLD.file, WORLD.content);
  const posted = postWhileDown(discordPath(dir), helloAsk(dir).id, text);
  expectExit(await runChild({ dir, phase: "recover", scenario: "stop", tag: "recover3" }));
  assertAskAfterStop(loadStop(dir), { id: posted.id, file: WORLD.file, content: WORLD.content });
}

const stopped = (expectation: Partial<StopExpectation> = {}) => (ctx: StopContext) => assertStop(ctx, { target: HELLO, ...expectation });
const retried = (expectation?: RetryExpectation) => (ctx: StopContext) => assertRetry(ctx, expectation);

export const STOP_POINTS: readonly StopPoint[] = [
  { id: "KS0a", row: "control", scenario: "stop", check: stopped() },
  { id: "KS0b", row: "control", scenario: "stop-resumed", check: stopped({ resumed: true }) },
  { id: "KS1", row: "CP-X1", scenario: "stop-resumed", killAt: "stop.before-commit#1", check: stopped({ resumed: true }) },
  { id: "KS2", row: "CP-X2", scenario: "stop-resumed", killAt: "stop.after-intent-commit#1", check: stopped({ resumed: true }) },
  { id: "KS3", row: "CP-X3", scenario: "stop-resumed", killAt: "stop.after-conversation-abort#1", check: stopped({ resumed: true }) },
  { id: "KS4", row: "CP-X4", scenario: "stop-resumed", killAt: "stop.after-task-abort#1", check: stopped({ resumed: true }) },
  { id: "KS5", row: "CP-X2", scenario: "stop", killAt: "stop.after-intent-commit#1", check: stopped() },
  { id: "KS6", row: "CP-X5", scenario: "stop", killAt: "quiescent", check: stopped(), after: askAfterStop },
  { id: "KS7", row: "catch-up", scenario: "stop-down", killAt: "exec.call:1", whileDown: stopWhileDown, check: stopped() },
  {
    id: "KS8",
    row: "CP-X2+CP-X7",
    scenario: "stop-resumed",
    killAt: "stop.after-intent-commit#1",
    recoverKills: ["stop.after-conversation-abort#1"],
    check: stopped({ resumed: true }),
  },
  {
    id: "KS9",
    row: "isolation",
    scenario: "stop-two",
    killAt: "stop.after-intent-commit#1",
    check: (ctx) => assertStop(ctx, { target: WORLD, other: HELLO }),
  },
];

export const RETRY_POINTS: readonly StopPoint[] = [
  { id: "KR0", row: "control", scenario: "retry-failed", check: retried({ retryStartedIn: "run" }) },
  { id: "KR1", row: "CP-R1", scenario: "retry-failed", killAt: "retry.before-commit#1", check: retried({ retryStartedIn: "recover" }) },
  { id: "KR2", row: "CP-R2", scenario: "retry-failed", killAt: "retry.after-commit#1", check: retried({ retryStartedIn: "recover" }) },
  { id: "KR3", row: "CP-R3", scenario: "retry-failed", killAt: "retry.after-handoff#1", check: retried({ retryStartedIn: "both" }) },
  { id: "KR4", row: "CP-R3", scenario: "retry-failed", killAt: "exec.after-submit#2", check: retried({ retryStartedIn: "both" }) },
];


export function runStopPoints(title: string, points: readonly StopPoint[]): void {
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
              point.check(loadStop(dir));
              await point.after?.(dir);
            });
          });
        }
      });
    }
  });
}
