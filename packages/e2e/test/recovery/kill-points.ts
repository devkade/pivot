import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACK_PREFIX, askMessage, callsIn, isRecoverTag, type InvariantOptions, type Loaded } from "./assertions.ts";
import { HELLO, resultFor } from "./scenarios.ts";

export interface PointContext {
  readonly ctx: Loaded;
  readonly ticketId: string;
  readonly threadId: string;
}

// Section 4.3 of the S2 contract as data. `killAt` is the run phase's kill; `recoverKills` are further kills, one per
// recover process, before the clean recover.
export interface KillPoint {
  readonly id: string;
  readonly row: string;
  readonly scenario: string;
  readonly killAt: string;
  readonly recoverKills?: readonly string[];
  readonly nonceWindowMs?: number;
  readonly invariants?: InvariantOptions;
  readonly extra?: (point: PointContext) => void;
}

const recoverCalls = (p: PointContext) => callsIn(p.ctx, isRecoverTag);
const sendsOf = (p: PointContext, match: (text: string) => boolean, tags: (tag: string) => boolean = isRecoverTag) =>
  callsIn(p.ctx, tags).flatMap((call) => (call.kind === "send" && match(call.text) ? [call] : []));
const isAck = (text: string): boolean => text.startsWith(ACK_PREFIX);
const isResult = (text: string): boolean => text === resultFor(HELLO.file);

// The send was in doubt after the kill; the nonce (window open) must have answered the repost.
function repostedByNonce(match: (text: string) => boolean): (p: PointContext) => void {
  return (p) => {
    const sends = sendsOf(p, match);
    assert.ok(sends.some((s) => s.kind === "send" && s.result === "deduped"), "the in-doubt send reached the platform and was deduped by its nonce");
    assert.equal(sends.filter((s) => s.kind === "send" && s.result === "posted").length, 0, "nothing was posted a second time");
  };
}

// The nonce window is closed: the extension must read the thread and find its own message instead of posting.
function foundInHistory(match: (text: string) => boolean): (p: PointContext) => void {
  return (p) => {
    assert.equal(sendsOf(p, match).length, 0, "the extension did not post again");
    const lookups = recoverCalls(p).filter((call) => call.kind === "history" && call.channelId === p.threadId && BigInt(call.afterId) < BigInt(p.threadId));
    assert.ok(lookups.length > 0, "the extension read the thread history before the thread's first message, as the in-doubt lookup does");
  };
}


// Thirteen rows were removed on 2026-11-16 (receive.before-commit, ticket.before/after-start-commit, report.before/after-
// commit, settle.before/after-seal, reply.after-receipt-commit, outbox.after-attempt/status-commit at both hits, and the
// crash inside Recovery): packages/core/test/recovery/recovery-points.test.ts and flow.test.ts crash at the same point in the
// same story and assert the same outcome. The checks only this file makes (a second recover changes nothing, no duplicate
// Trigger or Report in a Main call, at most one start per process) still run through K-R2 and the rows below.
// .scratch/ci-rules/delete-check.md has the evidence.
export const KILL_POINTS: readonly KillPoint[] = [
  { id: "K-R2", row: "CP-R2", scenario: "single", killAt: "receive.after-commit#1" },
  { id: "K-R3a", row: "CP-R3", scenario: "single", killAt: "main.call:1" },
  { id: "K-R3b", row: "CP-R3", scenario: "single", killAt: "main.call:3" },
  {
    id: "K-C1",
    row: "CP-C1",
    scenario: "single",
    killAt: "create.after-open-thread#1",
    extra: (p) => {
      assert.equal(p.ctx.discord.threadCreates.length, 1, "Discord shows one thread");
      const again = callsIn(p.ctx, isRecoverTag).filter((c) => c.kind === "thread" && c.result === "existing");
      assert.ok(again.length > 0, "the replayed create_ticket asked for the thread again and got the existing one");
    },
  },
  {
    id: "K-C2",
    row: "CP-C2",
    scenario: "single",
    killAt: "create.after-commit#1",
    extra: (p) => assert.equal(sendsOf(p, isAck, (tag) => tag === "run").length, 0, "the acknowledgement was posted after recovery, not before the kill"),
  },
  {
    id: "K-S3",
    row: "CP-S3",
    scenario: "single",
    killAt: "exec.after-submit#1",
    extra: (p) => {
      const firstTurns = p.ctx.events.filter((e) => e.t === "exec.call" && e.users === 1 && e.results === 0);
      assert.ok(firstTurns.length <= 2, `the first user turn ran ${firstTurns.length} times; at most the cut-off generation and its resumption`);
    },
  },
  {
    id: "K-E1",
    row: "CP-E1",
    scenario: "single",
    killAt: "exec.call:2",
    extra: (p) => assert.equal(readFileSync(join(p.ctx.dir, "work", p.ticketId, HELLO.file), "utf8"), HELLO.content),
  },
  {
    id: "K-E2",
    row: "CP-E2",
    scenario: "nudge",
    killAt: "exec.after-submit#2",
    extra: (p) => {
      const turns = p.ctx.events.flatMap((e) => (e.t === "exec.call" ? [e.users] : []));
      assert.equal(Math.max(...turns), 2, "the Executor saw the brief and exactly one nudge");
    },
  },
  { id: "K-P2b", row: "CP-P2", scenario: "extension-report", killAt: "report.after-commit#1", invariants: { shellEvidence: false } },
  { id: "K-O3a", row: "CP-O3", scenario: "single", killAt: "outbox.after-send#1", extra: repostedByNonce(isAck) },
  { id: "K-O3b", row: "CP-O3", scenario: "single", killAt: "outbox.after-send#2", extra: repostedByNonce(isResult) },
  { id: "K-O3c", row: "CP-O3", scenario: "single", killAt: "outbox.after-send#1", nonceWindowMs: 0, extra: foundInHistory(isAck) },
  { id: "K-O3d", row: "CP-O3", scenario: "single", killAt: "outbox.after-send#2", nonceWindowMs: 0, extra: foundInHistory(isResult) },
];

export function pointContext(ctx: Loaded, invariants?: InvariantOptions): PointContext {
  const ask = invariants?.asks?.[0] ?? HELLO;
  const threadId = askMessage(ctx, ask).id;
  const ticket = ctx.result.tickets.find((t) => t.startThread === `discord:${threadId}`);
  assert.ok(ticket, "the Ticket exists");
  return { ctx, ticketId: ticket.ticketId, threadId };
}
