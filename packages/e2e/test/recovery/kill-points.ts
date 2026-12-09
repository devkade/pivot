import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isStartLine, askMessage, callsIn, isRecoverTag, type Loaded } from "./assertions.ts";
import { HELLO } from "./scenarios.ts";

interface PointContext {
  readonly ctx: Loaded;
  readonly ticketId: string;
  readonly threadId: string;
}

// Section 4.3 of the S2 contract as data. `killAt` is the run phase's kill; `recoverKills` are further kills, one per
// recover process, before the clean recover.
interface KillPoint {
  readonly id: string;
  readonly row: string;
  readonly scenario: string;
  readonly killAt: string;
  readonly recoverKills?: readonly string[];
  readonly nonceWindowMs?: number;
  readonly extra?: (point: PointContext) => void;
}

const recoverCalls = (p: PointContext) => callsIn(p.ctx, isRecoverTag);
const sendsOf = (p: PointContext, match: (text: string) => boolean, tags: (tag: string) => boolean = isRecoverTag) =>
  callsIn(p.ctx, tags).flatMap((call) => (call.kind === "send" && match(call.text) ? [call] : []));
const isAck = isStartLine;

// The first send of the story is Main's own start line in the new thread (the core posts nothing at creation); K-O3a and
// K-O3c match it exactly (isAck), not by any wording.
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
export const KILL_POINTS: readonly KillPoint[] = [
  { id: "K-R2", row: "CP-R2", scenario: "single", killAt: "receive.after-commit#1" },
  // Call 4: Main's opening turn makes one more model call than it used to (its own start line in the new thread, then the
  // reply's result), so the relay of the Report is the fourth.
  { id: "K-R3b", row: "CP-R3", scenario: "single", killAt: "main.call:4" },
  {
    id: "K-E1",
    row: "CP-E1",
    scenario: "single",
    killAt: "exec.call:2",
    extra: (p) => assert.equal(readFileSync(join(p.ctx.dir, "work", p.ticketId, HELLO.file), "utf8"), HELLO.content),
  },
  { id: "K-O3a", row: "CP-O3", scenario: "single", killAt: "outbox.after-send#1", extra: repostedByNonce(isAck) },
  { id: "K-O3c", row: "CP-O3", scenario: "single", killAt: "outbox.after-send#1", nonceWindowMs: 0, extra: foundInHistory(isAck) },
  // P1: the card revision's commit landed, then the process died inside the plan tool before its result. Recovery must
  // find the same revision, not a second one. The e2e kit opens the Ticket with its own approved card (planApproval off,
  // the fixture's mode), so the effective card stays rev 1 while the scenario's card waits as the proposal.
  {
    id: "K-P1",
    row: "CP-P1",
    scenario: "plan",
    killAt: "plan.after-commit#1",
    extra: (p) => {
      const plans = p.ctx.events.filter((event) => event.t === "plan");
      assert.ok(plans.length >= 1, "a recover phase read the stored card");
      for (const plan of plans) {
        assert.equal(plan.rev, 1, "the card committed before the SIGKILL is still rev 1");
        assert.equal(plan.state, "approved");
        assert.equal(plan.approval, "off");
      }
    },
  },
];

export function pointContext(ctx: Loaded): PointContext {
  const threadId = askMessage(ctx, HELLO).id;
  const ticket = ctx.result.tickets.find((t) => t.startThread === `discord:${threadId}`);
  assert.ok(ticket, "the Ticket exists");
  return { ctx, ticketId: ticket.ticketId, threadId };
}
