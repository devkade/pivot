import assert from "node:assert/strict";
import { test } from "node:test";
import { ANSWER_TEXT, BLOCKING_QUESTION, questionIds, resultFor, waitStatus } from "./attention-kit.ts";
import {
  compactionParts,
  COMPACTING,
  faultTicket,
  rawCompactionCount,
  reopened,
  withCompaction,
  type CompactionParts,
  type CompactionWorld,
} from "./compaction-kit.ts";
import { SUMMARY_MAX_CHARS } from "../src/compaction.ts";
import { SOURCE, withTimeout } from "./kit.ts";
import { parseTicketList } from "./read-format.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";
import { parseSummary } from "./compaction-kit.ts";
import { parseCandidates } from "./follow-format.ts";

const ALPHA = "alpha blocked job";
const BETA = "beta working job";
const GAMMA = "invoice gamma job";

const heldAfterAnswer = (): CompactionParts => compactionParts((users) => users[0] === ALPHA && users.length > 1);

async function threeTickets(world: CompactionWorld) {
  const a = await world.ticket(ALPHA, "blocked");
  const b = await world.ticket(BETA, "working");
  const c = await world.ticket(GAMMA, "resumable");
  return { a, b, c };
}

const idsOf = (text: string): string[] =>
  parseTicketList(text)
    .items.map((entry) => entry.ticketId)
    .sort();

test("LR1: after two compactions an answer, a status question and an old-work request still work", TEST_OPTIONS, async () => {
  await withCompaction({ ...COMPACTING, parts: heldAfterAnswer() }, async (world) => {
    const { pivot, main, executor, telemetry } = world;
    const { a, b, c } = await threeTickets(world);
    await world.driveUntilCompactions(2, 400);

    const answer = await world.say(a.startThread, `ANSWER:${a.ticketId} ${ANSWER_TEXT}`);
    await withTimeout(executor.whenDelivered(1), "extension.deliver of the answer");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish the answer");
    const relay = main.calls.find((last) => last.text.includes(`ANSWER:${a.ticketId}`));
    assert.ok(relay, "Main saw the answer");
    assert.ok(parseCandidates(relay.text).cards.some((card) => card.ticketId === a.ticketId), "the router card names Ticket A");
    assert.ok(relay.text.includes(`question: q1 (blocking): ${BLOCKING_QUESTION}`), "and its open question, built from durable state");
    await telemetry.waitFor(async () => (await questionIds(pivot, a.ticketId)).length === 0, "A's question to close");
    assert.equal(executor.deliveries.length, 1);
    assert.ok(executor.deliveries[0]!.input.includes("q1") && executor.deliveries[0]!.input.includes(ANSWER_TEXT));
    assert.equal((await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: answer.triggerId }))?.kind, "main-session");

    const reads = main.readResults.length;
    await world.post("STATUS?");
    assert.equal(main.readResults.length, reads + 1, "Main called read_tickets");
    const listed = parseTicketList(main.readResults.at(-1)!);
    assert.deepEqual(idsOf(main.readResults.at(-1)!), [a.ticketId, b.ticketId].sort(), "A and B, not the completed C");
    assert.deepEqual(Object.fromEntries(listed.items.map((entry) => [entry.ticketId, entry.status])), { [a.ticketId]: "working", [b.ticketId]: "working" });

    await world.post("OLD:invoice");
    assert.equal(main.oldFinds.length, 1, "Main called read_tickets");
    assert.deepEqual(idsOf(main.oldFinds[0]!), [c.ticketId]);
    assert.equal(main.oldDelivers.length, 1, "and delivered to the match");
    const view = await pivot.core.read({ kind: "ticket", ticketId: c.ticketId });
    assert.equal(view?.stage, "open", "C is open again");
    assert.equal(view?.assignments, 2, "as the same Ticket, with a second Assignment");
    assert.equal((await pivot.core.read({ kind: "tickets", where: { text: "invoice" } })).total, 1, "no second Ticket");
  });
});

test("LR2: every summary is bounded and smaller than the context it replaced; the open Tickets carry over", TEST_OPTIONS, async () => {
  // Little is kept verbatim, so a compaction always replaces much more than the summary and the kept messages together: the
  // Main prompt is part of every request the window counts, so a larger prompt starts the first compaction with fewer
  // message characters, and a kept window that is large against them would make the context grow across a compaction.
  await withCompaction({ ...COMPACTING, compaction: { ...COMPACTING.compaction, keepRecentTokens: 100 } }, async (world) => {
    const { a, b } = await threeTickets(world);
    const samples: { summary: string; before: number; after: number }[] = [];
    let seen = 0;
    let previous = (await world.pivot.probe.mainContext()).chars;
    for (let posts = 0; seen < 2; posts += 1) {
      assert.ok(posts < 400, "two compactions within 400 posts");
      await world.fill(1);
      const count = await world.pivot.probe.mainCompactions();
      const context = await world.pivot.probe.mainContext();
      if (count > seen) {
        samples.push({ summary: context.summary!, before: previous, after: context.chars });
        seen = count;
      }
      previous = context.chars;
    }
    for (const sample of samples) {
      assert.ok(sample.summary.length <= SUMMARY_MAX_CHARS);
      assert.ok(sample.after < sample.before, `the context shrank (${sample.before} -> ${sample.after})`);
    }
    const ids = (text: string): string[] => parseSummary(text).open.map((entry) => entry.ticketId).sort();
    assert.deepEqual(ids(samples[0]!.summary), [a.ticketId, b.ticketId].sort());
    for (const id of ids(samples[0]!.summary)) assert.ok(ids(samples[1]!.summary).includes(id), "still in the second summary");
  });
});

test("LR3: a follow-up routed by the card after a compaction reaches its Ticket with no read tool", TEST_OPTIONS, async () => {
  await withCompaction({ ...COMPACTING }, async (world) => {
    const { b } = await threeTickets(world);
    await world.driveUntilCompactions(1);
    const reads = world.main.readResults.length;
    await world.say(b.startThread, `PLAIN:${b.ticketId} one more thing`);
    await withTimeout(world.executor.whenDelivered(1), "extension.deliver to B");
    await withTimeout(world.pivot.probe.mainIdle(), "Main to finish");
    assert.equal(world.executor.deliveries.at(-1)?.ticketId, b.ticketId);
    assert.equal(world.main.readResults.length, reads, "Main used no read tool");
  });
});

test("LR4: a stopped and a faulted Ticket are in the summary with their status", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const faulted = await faultTicket(compactionParts(), "epsilon faulted job", LIMIT);
  await withCompaction({ ...COMPACTING, restartLimit: LIMIT, parts: reopened(faulted.parts) }, async (world) => {
    const stopped = await world.ticket("delta stopped job", "stopped");
    await world.ticket(ALPHA, "blocked");
    await world.driveUntilCompactions(1);
    const parsed = parseSummary((await world.pivot.probe.mainContext()).summary!);
    assert.equal(parsed.open.find((entry) => entry.ticketId === faulted.ticketId)?.status, "faulted");
    assert.equal(parsed.ended.find((entry) => entry.ticketId === stopped.ticketId)?.status, "stopped");
    const found = await world.pivot.core.read({ kind: "tickets", where: { text: "delta" } });
    assert.deepEqual(found.items.map((entry) => entry.ticketId), [stopped.ticketId]);
    await world.post(`CALL:read_tickets ${JSON.stringify({ text: "delta" })}`);
    assert.deepEqual(idsOf(world.main.readResults.at(-1)!), [stopped.ticketId], "read_tickets finds it by text");
  });
});

test("CP8: after a compaction an old Trigger is a duplicate and an old Report is ignored; Main gets nothing", TEST_OPTIONS, async () => {
  await withCompaction({ ...COMPACTING }, async (world) => {
    const { pivot, main } = world;
    const c = await world.ticket(GAMMA, "completed");
    const old = await world.post("what time is it? (an old question)");
    const before = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: old.triggerId });
    await world.driveUntilCompactions(1);

    const calls = main.calls.length;
    assert.equal((await pivot.core.receive(old)).result, "duplicate");
    assert.deepEqual(await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: old.triggerId }), before);
    assert.equal((await pivot.core.report({ ticketId: c.ticketId, state: "ready", text: resultFor(GAMMA) })).result, "ignored");
    await withTimeout(pivot.probe.mainIdle(), "Main to stay idle");
    assert.equal(main.calls.length, calls, "no new Main turn");
  });
});

test("CP9: only the Main Session is compacted; the Executor conversations are not", TEST_OPTIONS, async () => {
  await withCompaction({ ...COMPACTING }, async (world) => {
    await threeTickets(world);
    await world.driveUntilCompactions(2, 400);
    assert.equal(await rawCompactionCount(world.parts.storage), await world.pivot.probe.mainCompactions(), "every compaction entry belongs to the root");
    assert.ok(world.exec.requests.length > 0);
    for (const users of world.exec.requests) {
      assert.ok(!users.some((text) => text.includes("compacted into the following summary")), "no Executor request carries a summary");
    }
  });
});

// Lowering Main's compaction start (issue #702) is a value of `runtime.compaction.backgroundPercent`: a percent of the
// window of the model Main reads. On this 20,000-token window a start at 50% is 10,000 tokens, well above the session's
// own base context and well below the blocking threshold (19,000), so each compaction is the lower start's. Main's summary
// is the durable Ticket snapshot at any start, and the bound and the read_tickets fallback (#507) are the same renderer's:
// what a lower start changes is when the context is replaced, never what the replacement carries.
const LOWER_START = { enabled: true, reserveTokens: 1000, keepRecentTokens: 400, backgroundPercent: 50 } as const;

test("LR6: at a lower Main start every summary still carries the live Tickets, the bound and the read_tickets footer", TEST_OPTIONS, async () => {
  await withCompaction({ mainContextWindow: 20_000, compaction: LOWER_START }, async (world) => {
    const { a, b, c } = await threeTickets(world);
    const open = [a.ticketId, b.ticketId].sort();
    let seen = 0;
    for (let round = 1; round <= 3; round += 1) {
      await world.driveUntilCompactions(seen + 1, 400);
      seen = await world.pivot.probe.mainCompactions();
      const { summary } = await world.pivot.probe.mainContext();
      assert.ok(summary, `compaction ${round} wrote a summary`);
      assert.ok(summary.length <= SUMMARY_MAX_CHARS, "the summary stays inside its bound");
      assert.match(summary, /^note: a snapshot taken at compaction; read_tickets and read_health show the current truth\.$/m, "and ends by sending Main to read_tickets");
      const parsed = parseSummary(summary);
      assert.deepEqual(parsed.open.map((entry) => entry.ticketId).sort(), open, `compaction ${round} lists every live Ticket`);
      assert.ok(parsed.ended.some((entry) => entry.ticketId === c.ticketId), "and the ended one");
      assert.ok(parsed.digest.length > 0, "with what was said before it");
      if (round === 1) assert.ok(parsed.digest.some((line) => line.startsWith("· report ")), "the Reports that preceded the first compaction");
    }
  });
});

test("CP10: a reopen after a compaction keeps the summary; Main answers and still lists the live Tickets", TEST_OPTIONS, async () => {
  const parts = heldAfterAnswer();
  let summary: string | undefined;
  let tickets: string[] = [];
  await withCompaction({ ...COMPACTING, parts }, async (world) => {
    const { a, b } = await threeTickets(world);
    tickets = [a.ticketId, b.ticketId].sort();
    await world.driveUntilCompactions(1);
    summary = (await world.pivot.probe.mainContext()).summary;
    assert.ok(summary);
  });

  await withCompaction({ ...COMPACTING, parts: reopened(parts) }, async (world) => {
    const { main, pivot } = world;
    assert.equal((await pivot.probe.mainContext()).summary, summary, "the same summary");
    const calls = main.calls.length;
    await world.fill(1);
    assert.equal(main.calls.length, calls + 1, "the first new Trigger got a normal answer");
    await world.post("STATUS?");
    assert.deepEqual(idsOf(main.readResults.at(-1)!), tickets);
    await waitStatus(pivot, world.telemetry, tickets[0]!, (await pivot.core.read({ kind: "ticket", ticketId: tickets[0]! }))!.status);
  });
});
