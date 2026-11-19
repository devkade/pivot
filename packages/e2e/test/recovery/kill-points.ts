import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { askMessage, callsIn, isRecoverTag, type CallRecord, type Loaded } from "./assertions.ts";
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
  readonly extra?: (point: PointContext) => void;
}

const recoverCalls = (p: PointContext) => callsIn(p.ctx, isRecoverTag);
type Send = Extract<CallRecord, { kind: "send" }>;

// A send into the Ticket's own Thread: its id is the person's message id, so the channel a send names says whether it
// was that Thread's. A created Ticket posts nothing, so the first send of this story is Main's one line in it (or the
// result), never a fixed acknowledgement line to match on.
const inTicketThread = (match: (send: Send) => boolean, tags: (tag: string) => boolean = isRecoverTag) =>
  (p: PointContext) =>
    callsIn(p.ctx, tags).flatMap((call) => (call.kind === "send" && call.channelId === p.threadId && match(call) ? [call] : []));
const sendsOf = (p: PointContext, match: (send: Send) => boolean, tags: (tag: string) => boolean = isRecoverTag) =>
  inTicketThread(match, tags)(p);

// The in-doubt send is the first one into the Ticket's Thread: Main's one start line, whose text nothing here knows.
// The Thread's other send is the relayed result, which is never in doubt, so the predicates below look at everything but it.
const notTheResult = (call: Send): boolean => call.text !== resultFor(HELLO.file);

// The send was in doubt after the kill; the nonce (window open) must have answered the repost.
function repostedByNonce(match: (send: Send) => boolean): (p: PointContext) => void {
  return (p) => {
    const sends = sendsOf(p, match);
    assert.ok(sends.some((s) => s.kind === "send" && s.result === "deduped"), "the in-doubt send reached the platform and was deduped by its nonce");
    assert.equal(sends.filter((s) => s.kind === "send" && s.result === "posted").length, 0, "nothing was posted a second time");
  };
}

// The nonce window is closed: the extension must read the thread and find its own message instead of posting.
function foundInHistory(match: (send: Send) => boolean): (p: PointContext) => void {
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
  { id: "K-R3b", row: "CP-R3", scenario: "single", killAt: "main.call:4" },
  {
    id: "K-E1",
    row: "CP-E1",
    scenario: "single",
    killAt: "exec.call:2",
    extra: (p) => assert.equal(readFileSync(join(p.ctx.dir, "work", p.ticketId, HELLO.file), "utf8"), HELLO.content),
  },
  { id: "K-O3a", row: "CP-O3", scenario: "single", killAt: "outbox.after-send#1", extra: repostedByNonce(notTheResult) },
  { id: "K-O3c", row: "CP-O3", scenario: "single", killAt: "outbox.after-send#1", nonceWindowMs: 0, extra: foundInHistory(notTheResult) },
];

export function pointContext(ctx: Loaded): PointContext {
  const threadId = askMessage(ctx, HELLO).id;
  const ticket = ctx.result.tickets.find((t) => t.startThread === `discord:${threadId}`);
  assert.ok(ticket, "the Ticket exists");
  return { ctx, ticketId: ticket.ticketId, threadId };
}
