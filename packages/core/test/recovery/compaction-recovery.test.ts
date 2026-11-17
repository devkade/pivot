import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey } from "@pivot/extension-api";
import type { FailpointName } from "../../src/index.ts";
import {
  assertNoDuplicatePosts,
  assertQuietCompactionReopen,
  assertResumedStory,
  compactionParts,
  COMPACTING,
  fillerText,
  parseSummary,
  postCounts,
  reopened,
  startCompaction,
  withCompaction,
  type CompactionParts,
  type CompactionWorld,
} from "../compaction-kit.ts";
import { parseTicketList } from "../read-format.ts";
import { crashAt, fell, TEST_OPTIONS } from "../recovery-kit.ts";
import { withTimeout } from "../kit.ts";

const ALPHA = "alpha blocked job";
const BETA = "beta working job";
const GAMMA = "invoice gamma job";

interface Tickets {
  readonly a: string;
  readonly b: string;
  readonly c: string;
  readonly threads: readonly string[];
}

async function threeTickets(world: CompactionWorld): Promise<Tickets> {
  const a = await world.ticket(ALPHA, "blocked");
  const b = await world.ticket(BETA, "working");
  const c = await world.ticket(GAMMA, "completed");
  return { a: a.ticketId, b: b.ticketId, c: c.ticketId, threads: [a.startThread, b.startThread, c.startThread] };
}

const idsOf = (text: string): string[] =>
  parseTicketList(text)
    .items.map((entry) => entry.ticketId)
    .sort();

interface Crashed {
  readonly parts: CompactionParts;
  readonly tickets: Tickets;
  // The filler whose turn needed the compaction.
  readonly pending: string;
}

// Three Tickets, then filler messages until the process dies at the named point of the first blocking compaction.
async function crashedDuringCompaction(point: FailpointName, restartLimit?: number): Promise<Crashed> {
  const parts = compactionParts();
  const crash = crashAt(point);
  const world = await startCompaction({ ...COMPACTING, parts, testHooks: crash.hooks, wrap: crash.wrap, ...(restartLimit === undefined ? {} : { restartLimit }) });
  const tickets = await threeTickets(world);
  let crashed = false;
  let pending = "";
  void crash.hit.then(() => {
    crashed = true;
  });
  void (async () => {
    for (let index = 0; index < 400 && !crashed; index += 1) {
      pending = fillerText(1000 + index);
      await world.pivot.messenger.emit({ text: pending, addressed: true });
      await world.pivot.probe.mainIdle();
    }
  })().catch(() => undefined);
  await fell(world.pivot, crash);
  return { parts, tickets, pending };
}

// After the reopen settled: nothing was duplicated or lost, and Main still answers a status question with the right ids.
async function assertIntact(world: CompactionWorld, tickets: Tickets): Promise<void> {
  const { pivot, main, telemetry } = world;
  await withTimeout(pivot.probe.mainIdle(), "Main to settle");
  await telemetry.waitFor(async () => (await pivot.probe.pendingReceipts()).length === 0, "the receipts to settle");
  const statusOf = async (ticketId: string) => (await pivot.core.read({ kind: "ticket", ticketId }))?.status;
  assert.deepEqual([await statusOf(tickets.a), await statusOf(tickets.b), await statusOf(tickets.c)], ["blocked", "working", "completed"]);
  assert.deepEqual((await pivot.core.read({ kind: "open-tickets" })).map((view) => view.ticketId).sort(), [tickets.a, tickets.b].sort());
  assert.equal(await pivot.probe.sealed(tickets.c), true, "the finished Ticket stays sealed");
  for (const thread of tickets.threads) {
    const texts = pivot.messenger.posts(threadKey(thread)).map((post) => post.text);
    assert.equal(new Set(texts).size, texts.length, "no message was posted twice");
  }
  await world.post("STATUS?");
  assert.deepEqual(idsOf(main.readResults.at(-1)!), [tickets.a, tickets.b].sort());
}

const summaryIds = async (world: CompactionWorld): Promise<string[]> =>
  parseSummary((await world.pivot.probe.mainContext()).summary!).open.map((entry) => entry.ticketId).sort();

for (const point of ["compaction.before-summary", "compaction.after-summary"] as const) {
  test(`${point === "compaction.before-summary" ? "CR1" : "CR2"}: a crash at ${point}#1 leaves exactly one compaction and one answer for the pending message`, TEST_OPTIONS, async () => {
    const { parts, tickets, pending } = await crashedDuringCompaction(point);
    let world = await startCompaction({ ...COMPACTING, parts: reopened(parts) });
    // Before the pending turn and everything after it: the driving loop's own flood of identical "ok" replies is not
    // part of the story `assertNoDuplicatePosts` checks below.
    const baseline = postCounts(world);
    try {
      await withTimeout(world.pivot.probe.mainIdle(), "the pending turn to finish");
      assert.equal(await world.pivot.probe.mainCompactions(), 1, "exactly one compaction entry");
      assert.equal(world.main.calls.filter((last) => last.text.includes(pending)).length, 1, "the pending message was answered once");
      assert.deepEqual(await summaryIds(world), [tickets.a, tickets.b].sort(), "the summary lists the open Tickets");
      await assertIntact(world, tickets);
      assert.equal(await world.pivot.probe.mainCompactions(), 1, "no second compaction for the same overflow");

      // The rest of the K1/K2 story (assertions.ts assertCompactStory, assertNoDuplicates): OLD:invoice resumes C,
      // nothing was posted twice anywhere, and a quiet reopen afterward changes nothing.
      await assertResumedStory(world, tickets.c, tickets.threads[2]!);
      assertNoDuplicatePosts(world, baseline);
      world = await assertQuietCompactionReopen(world, [tickets.a, tickets.b, tickets.c], { ...COMPACTING });
      assertNoDuplicatePosts(world, baseline);
    } finally {
      await world.stop();
    }
  });
}

test("CR3: a reopen after the summary was placed runs no new compaction and starts from the summary", TEST_OPTIONS, async () => {
  const parts = compactionParts();
  let tickets: Tickets | undefined;
  let summary: string | undefined;
  await withCompaction({ ...COMPACTING, parts }, async (world) => {
    tickets = await threeTickets(world);
    await world.driveUntilCompactions(1);
    summary = (await world.pivot.probe.mainContext()).summary;
  });
  await withCompaction({ ...COMPACTING, parts: reopened(parts) }, async (world) => {
    await withTimeout(world.pivot.probe.mainIdle(), "Main to settle");
    assert.equal(await world.pivot.probe.mainCompactions(), 1);
    assert.equal((await world.pivot.probe.mainContext()).summary, summary, "the context starts with the summary");
    await assertIntact(world, tickets!);
    assert.equal(await world.pivot.probe.mainCompactions(), 1);
  });
});

test("CR4: a compaction cut off past the restart limit shows degraded on the board; the next input retries it", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const first = await crashedDuringCompaction("compaction.before-summary", LIMIT);
  let parts = first.parts;
  const entryOf = async (world: CompactionWorld) =>
    (await world.pivot.core.read({ kind: "health" })).find((entry) => entry.key === "core/main-compaction");
  for (let kills = 1; ; kills += 1) {
    assert.ok(kills <= LIMIT + 3, "the compaction failed within the bound");
    parts = reopened(parts);
    const crash = crashAt("compaction.before-summary");
    const gate = { open: true };
    const hooks = { failpoint: (name: FailpointName, hit: number) => (gate.open ? crash.hooks.failpoint!(name, hit) : undefined) };
    const opened = await startCompaction({ ...COMPACTING, parts, restartLimit: LIMIT, testHooks: hooks, wrap: crash.wrap }).then(
      (started) => ({ started }),
      (error: unknown) => ({ error }),
    );
    if ("error" in opened) {
      await crash.hit;
      continue;
    }
    const world = opened.started;
    const degraded = async (): Promise<boolean> => (await entryOf(world).catch(() => undefined))?.status === "degraded";
    const outcome = await Promise.race([
      crash.hit.then(() => "crashed" as const),
      world.telemetry.waitFor(degraded, "the board to show degraded").then(() => "degraded" as const, () => "crashed" as const),
    ]);
    if (outcome === "crashed") {
      await fell(world.pivot, crash);
      continue;
    }
    gate.open = false;
    assert.ok(kills >= LIMIT, "the limit was exceeded by crashes, not by chance");
    assert.equal(world.main.calls.filter((last) => last.text.includes(first.pending)).length, 0, "the waiting turn did not run");
    await world.post(fillerText(9000));
    await world.telemetry.waitFor(async () => (await entryOf(world))?.status === "ok", "the board to return to ok");
    assert.ok((await world.pivot.probe.mainCompactions()) >= 1, "the retry placed a summary");
    assert.deepEqual(await summaryIds(world), [first.tickets.a, first.tickets.b].sort());
    await world.stop();
    return;
  }
});
