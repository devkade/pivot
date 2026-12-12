import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { threadKey } from "@pivot/extension-api";
import type { TicketSummary } from "../src/api.ts";
import { CLEARED_NOTE, digestOf, DIGEST_MAX, DIGEST_TEXT_MAX, renderClearHeader, renderSummary, SUMMARY_ENDED_MAX, SUMMARY_MAX_CHARS, SUMMARY_OPEN_MAX } from "../src/compaction.ts";
import { faultText } from "../src/messages.ts";
import { clip } from "../src/view-text.ts";
import { BLOCKING_QUESTION, resultFor } from "./attention-kit.ts";
import { COMPACTING, fillerText, parseSummary, SUMMARY_TEXT, withCompaction, type CompactionWorld } from "./compaction-kit.ts";
import { parseTrigger, relayNames } from "./kit.ts";
import { NEWS_NOTE } from "./read-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const ALPHA = "alpha blocked job";
const BETA = "beta working job";
const GAMMA = "invoice gamma job";
const DELTA = "delta news job";

async function threeTickets(world: CompactionWorld) {
  const a = await world.ticket(ALPHA, "blocked");
  const b = await world.ticket(BETA, "working");
  const c = await world.ticket(GAMMA, "completed");
  return { a, b, c };
}

test("CP2: the summary lists open and ended Tickets from durable state, and the Main model made no summary call (A1, A3)", TEST_OPTIONS, async () => {
  await withCompaction(COMPACTING, async (world) => {
    const { a, b, c } = await threeTickets(world);
    await world.driveUntilCompactions(1);

    const { summary } = await world.pivot.probe.mainContext();
    assert.ok(summary, "the context starts with the summary");
    assert.ok(summary.length <= SUMMARY_MAX_CHARS);
    const parsed = parseSummary(summary);
    assert.equal(parsed.openTotal, 2);
    const byId = new Map(parsed.open.map((item) => [item.ticketId, item]));
    const alpha = byId.get(a.ticketId);
    assert.ok(alpha, "A is listed");
    assert.equal(alpha.status, "blocked");
    assert.equal(alpha.title, "Ticket work report");
    assert.equal(alpha.start, a.startThread);
    assert.deepEqual(
      alpha.questions.map((question) => ({ id: question.id, blocking: question.blocking, text: question.text })),
      [{ id: "q1", blocking: true, text: BLOCKING_QUESTION }],
    );
    const beta = byId.get(b.ticketId);
    assert.ok(beta, "B is listed");
    assert.equal(beta.status, "working");
    assert.equal(beta.title, "Ticket work report");
    assert.equal(beta.start, b.startThread);
    assert.deepEqual(beta.questions, []);
    assert.equal(parsed.endedTotal, 1);
    assert.equal(parsed.ended[0]?.ticketId, c.ticketId);
    assert.equal(parsed.ended[0]?.status, "completed");
    assert.ok(parsed.ended[0]?.outcome?.includes(resultFor(GAMMA)));
    assert.ok(parsed.digest.some((line) => line.startsWith("· trigger ")), "the digest names what was said");

    assert.equal(world.pivot.mainFaux.state.callCount, world.main.calls.length, "one model call per turn, none for a summary");
  });
});

test("CP3: a manual compaction right after the Tickets exist, and a second one that carries the digest forward", TEST_OPTIONS, async () => {
  // Both branches append prompt guidance; leave room for the fillers without an extra automatic compaction.
  await withCompaction({ ...COMPACTING, mainContextWindow: 16000 }, async (world) => {
    const { a, b, c } = await threeTickets(world);
    const { probe } = world.pivot;
    await probe.compactMain();
    assert.equal(await probe.mainCompactions(), 1);
    const first = parseSummary((await probe.mainContext()).summary!);
    assert.deepEqual(first.open.map((item) => item.ticketId).sort(), [a.ticketId, b.ticketId].sort());
    assert.equal(first.ended[0]?.ticketId, c.ticketId);
    assert.ok(first.digest.length > 0);

    await world.fill(6);
    await probe.compactMain();
    assert.equal(await probe.mainCompactions(), 2);
    const second = parseSummary((await probe.mainContext()).summary!);
    assert.deepEqual(second.open.map((item) => item.ticketId).sort(), [a.ticketId, b.ticketId].sort());
    assert.ok(second.digest.length <= DIGEST_MAX);
    for (const line of first.digest) assert.ok(second.digest.includes(line), `the first summary's digest line is carried forward: ${line}`);
    assert.ok(second.digest.length > first.digest.length, "and the newer messages are added");
  });
});

const ITEM_TIME = 1_700_000_000_000;

function item(index: number, extra: Partial<TicketSummary> = {}): TicketSummary {
  return {
    ticketId: `tkt-${String(index).padStart(4, "0")}`,
    displayId: `tkt-${String(index).padStart(4, "0")}`,
    title: `t${index}`,
    status: "working",
    stage: "open",
    startThread: threadKey(`th:${index}`),
    threads: [threadKey(`th:${index}`)],
    startedAt: ITEM_TIME,
    updatedAt: ITEM_TIME - index * 1000,
    assignments: 1,
    questions: [],
    ...extra,
  };
}

test("compaction keeps a requested model and thinking level for open and ended Tickets without changing default summaries", () => {
  const base = { asOf: ITEM_TIME, open: [item(1)], openTotal: 1, ended: [item(2, { status: "completed", stage: "completed" })], endedTotal: 1, digest: [] };
  const unchanged = renderSummary(base);
  assert.doesNotMatch(unchanged, /model:|thinking:/);
  const model = { provider: "test-provider", model: "requested-model" };
  const chosen = renderSummary({ ...base, open: base.open.map((entry) => ({ ...entry, model, thinkingLevel: "high" })), ended: base.ended.map((entry) => ({ ...entry, model, thinkingLevel: "high" })) });
  assert.equal(chosen.split("  model: test-provider/requested-model").length - 1, 2);
  assert.equal(chosen.split("  thinking: high").length - 1, 2);
  const parsed = parseSummary(chosen);
  assert.equal(parsed.open[0]?.model, "test-provider/requested-model");
  assert.equal(parsed.open[0]?.thinkingLevel, "high");
  assert.equal(parsed.ended[0]?.model, "test-provider/requested-model");
  assert.equal(parsed.ended[0]?.thinkingLevel, "high");
  assert.equal(chosen.replaceAll("\n  model: test-provider/requested-model", "").replaceAll("\n  thinking: high", ""), unchanged);
});

const headerOf = (ticketId: string): string => `ticket ${ticketId} (`;

test("CP4: renderSummary keeps the bounds, the counts and the drop order", TEST_OPTIONS, () => {
  const open = Array.from({ length: 120 }, (_, index) => item(index));
  const ended = Array.from({ length: 60 }, (_, index) => item(1000 + index, { status: "completed", stage: "completed" }));
  const digest = Array.from({ length: 100 }, (_, index) => `· report tkt-${index} ready: line ${index}`);
  const text = renderSummary({ asOf: ITEM_TIME, open, openTotal: 120, ended, endedTotal: 60, digest });
  assert.ok(text.length <= SUMMARY_MAX_CHARS);
  const parsed = parseSummary(text);
  assert.equal(parsed.openTotal, 120);
  assert.deepEqual(parsed.open.map((entry) => entry.ticketId), open.slice(0, SUMMARY_OPEN_MAX).map((entry) => entry.ticketId));
  assert.equal(parsed.overflow, 120 - SUMMARY_OPEN_MAX);
  assert.equal(parsed.endedTotal, 60);
  assert.equal(parsed.endedShown, SUMMARY_ENDED_MAX);
  assert.equal(parsed.ended.length, SUMMARY_ENDED_MAX);
  assert.equal(parsed.older, 60 - SUMMARY_ENDED_MAX);
  assert.deepEqual(parsed.digest, digest.slice(-DIGEST_MAX), "the newest digest lines");

  const bulkyDigest = Array.from({ length: DIGEST_MAX }, (_, index) => `· report tkt-${index} ready: ${"d".repeat(180)} ${index}`);
  const squeezed = renderSummary({ asOf: ITEM_TIME, open, openTotal: 120, ended, endedTotal: 60, digest: bulkyDigest });
  assert.ok(squeezed.length <= SUMMARY_MAX_CHARS);
  const kept = parseSummary(squeezed);
  assert.ok(kept.digest.length > 0 && kept.digest.length < DIGEST_MAX, "digest lines are dropped first");
  assert.deepEqual(kept.digest, bulkyDigest.slice(-kept.digest.length), "oldest first");
  assert.equal(kept.ended.length, SUMMARY_ENDED_MAX, "while the ended Tickets are kept");

  const heavy = Array.from({ length: SUMMARY_OPEN_MAX }, (_, index) =>
    item(index, { latest: `progress: ${"l".repeat(150)}`, questions: [{ id: "q1", text: "w".repeat(160), blocking: true, askedAt: ITEM_TIME }] }),
  );
  const forced = renderSummary({ asOf: ITEM_TIME, open: heavy, openTotal: heavy.length, ended: ended.slice(0, 5), endedTotal: 5, digest: bulkyDigest });
  assert.ok(forced.length <= SUMMARY_MAX_CHARS);
  const survivors = parseSummary(forced);
  assert.equal(survivors.open.length, SUMMARY_OPEN_MAX, "the ticket line of every open Ticket stays");
  assert.deepEqual(survivors.digest, [], "digest first");
  assert.equal(survivors.ended.length, 0, "then the ended Tickets");
  assert.ok(!forced.includes("  latest: "), "then the latest lines");
  for (const entry of survivors.open) for (const question of entry.questions) assert.ok(question.text.length <= 80, "then the question text");
  for (const line of heavy.map((entry) => headerOf(entry.ticketId))) assert.ok(forced.includes(line));

  const huge = renderSummary({ asOf: ITEM_TIME, open: [item(1, { startThread: threadKey("x".repeat(1_000_000)) })], openTotal: 1, ended: [], endedTotal: 0, digest: [] });
  assert.ok(huge.length <= SUMMARY_MAX_CHARS, "even a text that cannot be trimmed stays bounded");
});

test("CP4b: too long for its budget, a snapshot gives up whole Ticket blocks and counts what it left out", TEST_OPTIONS, () => {
  // 40 open Tickets whose fixed headers and question lines alone pass 8,000 characters (#507).
  const open = Array.from({ length: 40 }, (_, index) =>
    item(index, {
      title: `Ticket ${index} with a title of about fifty characters`,
      questions: [{ id: "q1", text: `Is it done yet? ${"w".repeat(100)}`, blocking: true, askedAt: ITEM_TIME }],
    }),
  );
  const note = "note: a snapshot taken at compaction; read_tickets and read_health show the current truth.";
  const paths = [
    ["the summary", renderSummary({ asOf: ITEM_TIME, open, openTotal: 40, ended: [], endedTotal: 0, digest: [] }), note],
    ["the /clear header", renderClearHeader({ asOf: ITEM_TIME, open, openTotal: 40, ended: [], endedTotal: 0 }), CLEARED_NOTE],
  ] as const;
  for (const [label, text, footer] of paths) {
    assert.ok(text.length <= SUMMARY_MAX_CHARS, `${label} stays in budget`);
    assert.ok(text.endsWith(`\n${footer}`), `${label} ends on a complete footer that sends Main to read_tickets`);
    const parsed = parseSummary(text);
    assert.ok(parsed.open.length > 0 && parsed.open.length < 40, `${label} keeps the blocks that fit`);
    assert.equal(parsed.open.length + (parsed.overflow ?? 0), 40, `${label} counts what it left out`);
    assert.match(text, /^open-overflow: \d+ more open tickets; call read_tickets$/m, `${label} says which tool reads the rest`);
    for (const entry of parsed.open) assert.ok(text.includes(headerOf(entry.ticketId)), `${label} writes each kept Ticket whole`);
  }
});

const userMessage = (text: string): Message => ({ role: "user", content: text, timestamp: 0 });

test("stored note and heartbeat relay headers still compact as the same progress state", () => {
  const header = "[report ticket T-1] state: progress";
  const tail = "; answer in plain text in this conversation\n";
  assert.deepEqual(digestOf([
    userMessage(`${header} (a note from the executor, not a heartbeat)${tail}Note from the Executor, not a result: retained reader`),
    userMessage(`${header}${tail}reading the old file`),
  ]), [
    "· report T-1 progress: Note from the Executor, not a result: retained reader",
    "· report T-1 progress: reading the old file",
  ]);
});

test("CP5: digestOf turns the real relay formats into exact lines and ignores everything else", TEST_OPTIONS, async () => {
  await withCompaction(COMPACTING, async (world) => {
    const a = await world.ticket(ALPHA, "blocked");
    const n = await world.ticket(DELTA, "news");
    await world.post(fillerText(1));
    const relays = world.main.calls.map((last) => last.text).filter((text) => text.startsWith("[trigger ") || text.startsWith("[report ticket "));
    const triggerRelay = relays.find((text) => text.includes(fillerText(1)));
    const reportRelay = relays.find((text) => relayNames(text, a.ticketId));
    const newsRelay = relays.find((text) => relayNames(text, n.ticketId) && text.includes("] state: progress;"));
    assert.ok(triggerRelay && reportRelay && newsRelay);
    // The digest carries exactly what the relay showed: the id a person reads, `<slug>-<ticketId>`.
    const shown = /^\[report ticket (\S+)\]/.exec(reportRelay)![1]!;
    const shownNews = /^\[report ticket (\S+)\]/.exec(newsRelay)![1]!;
    const fault = faultText(shown, a.startThread, ALPHA);
    const previous = `The conversation history before this point was compacted into the following summary:\n\n<summary>\npivot-state asof=x\ndigest:\n· report old-1 ready: earlier\nnote: n\n</summary>`;
    const huge = `[trigger fake-messenger:big] from Someone in thread fake:thread:x\n\n${"z".repeat(1_000_000)}`;

    const lines = digestOf([
      userMessage(previous),
      userMessage(triggerRelay),
      userMessage("hello, not a relay"),
      { role: "assistant", content: [{ type: "text", text: "[fault ticket nope]" }] } as unknown as Message,
      userMessage(reportRelay),
      userMessage(newsRelay),
      userMessage(fault),
      userMessage(huge),
    ]);
    const trigger = parseTrigger(triggerRelay)!;
    const author = /^\[trigger \S+\] from (.*) in thread /.exec(triggerRelay)![1]!;
    const reportBody = reportRelay.split("\n")[1]!;
    assert.deepEqual(lines, [
      "· report old-1 ready: earlier",
      `· trigger ${trigger.ref} ${author} @${trigger.thread}: ${clip(fillerText(1), DIGEST_TEXT_MAX)}`,
      `· report ${shown} blocked: ${clip(reportBody, DIGEST_TEXT_MAX)}`,
      `· report ${shownNews} progress: ${clip(NEWS_NOTE, DIGEST_TEXT_MAX)}`,
      `· fault ${shown}`,
      `· trigger fake-messenger:big Someone @fake:thread:x: ${"z".repeat(DIGEST_TEXT_MAX - 3)}...`,
    ]);
    assert.equal(digestOf(Array.from({ length: 50 }, (_, index) => userMessage(faultText(`tkt-${index}`, threadKey("th"), "t")))).length, DIGEST_MAX);
  });
});

test("CP6: when the hook fails Durable summarises with the model; the turn still completes (A7)", TEST_OPTIONS, async () => {
  const reports: { kind: string; error: unknown }[] = [];
  await withCompaction(
    {
      ...COMPACTING,
      onReport: (report) => void reports.push(report),
      testHooks: {
        failpoint(name) {
          if (name === "compaction.before-summary") throw new Error("injected failure in the hook");
        },
      },
    },
    async (world) => {
      await threeTickets(world);
      await world.driveUntilCompactions(1);
      assert.ok(world.main.summaryRequests.length >= 1, "the Main model was asked for a summary");
      assert.equal((await world.pivot.probe.mainContext()).summary, SUMMARY_TEXT);
      assert.ok(reports.some((report) => report.kind === "extension_error" && String(report.error).includes("injected failure in the hook")));
      await world.fill(1);
    },
  );
});
