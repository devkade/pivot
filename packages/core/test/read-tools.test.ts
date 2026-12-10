import assert from "node:assert/strict";
import { test } from "node:test";
import type { HealthEntry } from "@pivot/extension-api";
import { LIVE_STATUSES } from "../src/search.ts";
import { formatTicket, TOOL_OUTPUT_MAX } from "../src/view-text.ts";
import { BLOCKING_QUESTION, QUESTION } from "./attention-kit.ts";
import { parseCandidates } from "./follow-format.ts";
import { postedTexts } from "./follow-kit.ts";
import { withTimeout } from "./kit.ts";
import { parseHealth, parseTicketDetail, parseTicketList } from "./read-format.ts";
import { T0, ticketsOf, withReads, type Kind, type ReadWorld } from "./read-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const LONG = { timeout: 180_000 };
const sorted = (values: readonly string[]): string[] => [...values].sort();

async function viewOf(world: ReadWorld, ticketId: string) {
  const view = await world.pivot.core.read({ kind: "ticket", ticketId });
  assert.ok(view, `Ticket ${ticketId} exists`);
  return view;
}

test("TL1: STATUS? makes Main call read_tickets with no filter: the reply carries exactly the live ids; header, counts and the blocked question parse", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, main } = world;
    const live = [
      (await world.ticket("Collect Q3 invoices", "working")).ticketId,
      (await world.ticket("Plan the migration", "blocked")).ticketId,
      (await world.ticket("Summarise the backlog", "attention")).ticketId,
    ];
    const ended: Kind[] = [...Array<Kind>(8).fill("completed"), "dropped", "dropped", "stopped"];
    for (const [index, kind] of ended.entries()) await world.ticket(`finished ${index}`, kind);

    const before = main.readResults.length;
    await pivot.messenger.emit({ text: "STATUS?", addressed: true });
    await withTimeout(main.whenReadResults(before + 1), "the read_tickets result");
    await withTimeout(pivot.probe.mainIdle(), "Main to reply");

    const reply = postedTexts(pivot, pivot.messenger.channel).find((text) => text.startsWith("ids: "));
    assert.ok(reply, "Main replied with the ids it parsed");
    assert.deepEqual(sorted(reply.slice("ids: ".length).split(",")), sorted(live));

    const listed = parseTicketList(main.readResults[before]!);
    assert.equal(listed.shown, 3);
    assert.equal(listed.matching, 3);
    assert.deepEqual(listed.counts, (await ticketsOf(pivot)).counts);
    assert.equal(listed.counts.completed, 8);
    const blocked = listed.items.find((item) => item.ticketId === live[1])!;
    const question = (await viewOf(world, live[1]!)).questions[0]!;
    assert.deepEqual(blocked.questions, [{ id: question.id, blocking: true, text: BLOCKING_QUESTION }]);
    assert.equal(blocked.status, "blocked");
    world.release();
  });
});

test("TL2: read_tickets for every status parses; an unknown id is unknown_ticket", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const expected: Record<string, { kind: Kind; stage: string; report: boolean; outcome: boolean; question?: string }> = {
      "tl2 working": { kind: "working", stage: "open", report: false, outcome: false },
      "tl2 attention": { kind: "attention", stage: "open", report: true, outcome: false, question: QUESTION },
      "tl2 blocked": { kind: "blocked", stage: "open", report: true, outcome: false, question: BLOCKING_QUESTION },
      "tl2 idle": { kind: "idle", stage: "open", report: true, outcome: false },
      "tl2 completed": { kind: "completed", stage: "completed", report: true, outcome: true },
      "tl2 dropped": { kind: "dropped", stage: "dropped", report: true, outcome: true },
      "tl2 stopped": { kind: "stopped", stage: "stopped", report: false, outcome: false },
    };
    for (const [brief, want] of Object.entries(expected)) {
      const { ticketId, startThread } = await world.ticket(brief, want.kind);
      const detail = parseTicketDetail(await world.call("read_tickets", { ticketId }));
      const view = await viewOf(world, ticketId);
      assert.equal(detail.ticketId, ticketId);
      assert.equal(detail.status, view.status);
      assert.equal(detail.stage, want.stage);
      assert.equal(detail.title, brief);
      assert.equal(detail.brief, brief);
      assert.equal(detail.threads.start, startThread);
      assert.equal(detail.assignments, view.assignments);
      assert.equal(detail.latestReport !== undefined, want.report, `${brief}: latest report`);
      assert.equal(detail.outcome !== undefined, want.outcome, `${brief}: outcome`);
      assert.deepEqual(
        detail.questions.map((question) => question.text),
        want.question === undefined ? [] : [want.question],
      );
      if (want.outcome) assert.equal(detail.outcome?.state, want.kind === "dropped" ? "dropped" : "ready");
    }
    assert.equal(await world.call("read_tickets", { ticketId: "nope" }), "unknown_ticket: no Ticket nope");
    world.release();
  });
});

test("TL3: read_tickets by text, thread and status; a limit follows next: through the tool without repeating", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const done: string[] = [];
    for (let index = 0; index < 5; index++) {
      world.clock.set(T0 + index * 1000);
      done.push((await world.ticket(`find alpha ${index}`, "completed")).ticketId);
    }
    const open = await world.ticket("find beta", "working");

    const found = async (args: Record<string, unknown>) => parseTicketList(await world.call("read_tickets", args));
    assert.deepEqual(sorted((await found({ text: "alpha" })).items.map((item) => item.ticketId)), sorted(done));
    assert.deepEqual((await found({ text: "beta" })).items.map((item) => item.ticketId), [open.ticketId]);
    assert.deepEqual((await found({ threadKey: open.startThread })).items.map((item) => item.ticketId), [open.ticketId]);
    assert.deepEqual((await found({ status: ["working"] })).items.map((item) => item.ticketId), [open.ticketId]);

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 5; pages++) {
      const page = await found({ status: ["completed"], limit: 2, ...(cursor === undefined ? {} : { cursor }) });
      assert.equal(page.matching, 5);
      assert.ok(page.items.length <= 2);
      seen.push(...page.items.map((item) => item.ticketId));
      cursor = page.next;
      if (cursor === undefined) break;
    }
    assert.equal(cursor, undefined, "the last page has no next");
    assert.deepEqual(seen, [...done].reverse(), "newest first, nothing repeated");
    world.release();
  });
});

test("TL4: read_tickets without a filter lists exactly the unfinished tickets, whichever empty form it is called with", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const live = [(await world.ticket("tl4 working", "working")).ticketId, (await world.ticket("tl4 blocked", "blocked")).ticketId];
    await world.ticket("tl4 finished", "completed");
    for (const args of [{}, { text: "   " }, { status: [] }]) {
      const page = parseTicketList(await world.call("read_tickets", args));
      assert.deepEqual(sorted(page.items.map((item) => item.ticketId)), sorted(live), JSON.stringify(args));
      assert.equal(page.counts.completed, 1, "the counts cover every status, the finished ones included");
    }
    world.release();
  });
});

test("TL5: a list over the cap ends with truncated: and next:, the last block is whole and next continues exactly after it", LONG, async () => {
  await withReads({}, async (world) => {
    const { pivot, clock } = world;
    const TICKETS = 10;
    for (let index = 0; index < TICKETS; index++) {
      clock.set(T0 + index * 1000);
      await world.ticket(`Ticket ${index} ${"w".repeat(300)}`, "wide");
    }
    const all = (await ticketsOf(pivot, { where: { status: LIVE_STATUSES }, limit: 25 })).items;
    assert.equal(all.length, TICKETS);

    const text = await world.call("read_tickets", { limit: 25 });
    assert.ok(text.length <= TOOL_OUTPUT_MAX, `${text.length} characters`);
    const page = parseTicketList(text);
    assert.ok(page.truncated, "truncated:");
    assert.ok(page.items.length > 0 && page.items.length < TICKETS);
    assert.deepEqual(page.truncated, { shown: page.items.length, of: TICKETS });
    assert.equal(page.shown, page.items.length);
    assert.deepEqual(
      page.items.map((item) => item.ticketId),
      all.slice(0, page.items.length).map((item) => item.ticketId),
    );
    const last = all[page.items.length - 1]!;
    assert.equal(page.next, `${last.updatedAt}:${last.ticketId}`);
    for (const item of page.items) {
      assert.ok(item.questions.length === 3 && item.moreQuestions === 5, "three questions and the rest counted");
      assert.ok(item.title.length <= 80);
    }

    const rest = parseTicketList(await world.call("read_tickets", { limit: 25, cursor: page.next }));
    assert.equal(rest.items[0]?.ticketId, all[page.items.length]?.ticketId, "continues exactly after the last shown block");
    world.release();
  });
});

test("TL6: read_health mirrors the messenger entry (worst first), adds core/main-compaction, and caps the lines", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, clock } = world;
    const name = pivot.messenger.name;
    const reports = (status: HealthEntry["status"]): HealthEntry[] => [{ key: "connection", status, detail: `now ${status}`, updatedAt: T0 }];
    clock.set(T0 + 1);

    for (const status of ["degraded", "down"] as const) {
      Object.assign(pivot.messenger, { health: () => reports(status) });
      const board = parseHealth(await world.call("read_health"));
      assert.equal(board.count, 2);
      assert.deepEqual(
        board.entries.map((entry) => [entry.key, entry.status]),
        status === "down" ? [[`${name}/connection`, "down"], ["core/main-compaction", "ok"]] : [[`${name}/connection`, "degraded"], ["core/main-compaction", "ok"]],
      );
      assert.equal(board.entries[0]?.detail, `now ${status}`);
    }

    Object.assign(pivot.messenger, { health: () => Array.from({ length: 45 }, (_, index): HealthEntry => ({ key: `part-${String(index).padStart(2, "0")}`, status: "ok", updatedAt: T0 })) });
    const text = await world.call("read_health");
    const board = parseHealth(text);
    assert.equal(board.count, 46);
    assert.equal(board.entries.length, 40);
    assert.equal(board.more, 6);
    assert.ok(text.length <= TOOL_OUTPUT_MAX);
  });
});

test("TL6b: a configured zone renders read_health's times on that wall clock, the epoch instant unchanged", TEST_OPTIONS, async () => {
  // The dev instance's case: a health entry at 02:26:47Z is 11:26 on KST, not a stale morning time.
  const instant = Date.parse("2026-11-10T02:26:47Z");
  await withReads({ timeZone: "Asia/Seoul" }, async (world) => {
    const { pivot, clock } = world;
    Object.assign(pivot.messenger, { health: () => [{ key: "connection", status: "ok", detail: "now ok", updatedAt: instant }] });
    clock.set(instant + 1_000);

    const text = await world.call("read_health");
    const board = parseHealth(text);
    const connection = board.entries.find((entry) => entry.key.endsWith("/connection"));
    assert.ok(connection, `the messenger's entry is in the board: ${text}`);
    assert.equal(board.asOf, "2026-11-10T11:26:48.000+09:00", "the header's asof is the clock's instant on KST");
    assert.equal(connection.updated, "2026-11-10T11:26:47.000+09:00");
    assert.ok(!text.includes("02:26"), `no UTC time leaks into the text: ${text}`);
    assert.equal(Date.parse(connection.updated), instant, "same instant, only its written clock differs");
  });
});

test("TL7: the same read call twice gives the same text and changes nothing (replay safe)", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot } = world;
    const { ticketId } = await world.ticket("replayed", "attention");
    const state = await ticketsOf(pivot);
    for (const [tool, args] of [["read_tickets", {}], ["read_tickets", { ticketId }], ["read_tickets", { text: "replayed" }], ["read_health", {}]] as const) {
      const first = await world.call(tool, args);
      const second = await world.call(tool, args);
      assert.equal(second, first, tool);
    }
    assert.deepEqual(await ticketsOf(pivot), state);
  });
});

test("TL8: a Main that never calls a read tool gets the same candidate cards as before", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, main } = world;
    const { ticketId, startThread } = await world.ticket("Cards stay", "working");
    const trigger = await world.deliver(ticketId, startThread, "QUICK: hello", false);
    await withTimeout(pivot.probe.mainIdle(), "Main to see the message");
    const relay = main.calls.map((call) => call.text).find((text) => text.includes(trigger.triggerId) && text.includes("QUICK: hello"));
    assert.ok(relay, "Main saw the message");
    const { cards } = parseCandidates(relay);
    assert.deepEqual(
      cards.map((card) => [card.ticketId, card.stage, card.title]),
      [[ticketId, "open", "Cards stay"]],
    );
    world.release();
  });
});

test("TL9: read_tickets shows the Ticket's own texts whole: a report, evidence and outcome past the old 800/400/1200 cuts", () => {
  const long = (mark: string) => `${mark}\n${"y".repeat(9000)} end-of-${mark}`;
  const text = formatTicket({
    displayId: "t-1",
    status: "completed",
    title: "long",
    stage: "completed",
    startThread: undefined,
    threads: [],
    startedAt: T0,
    updatedAt: T0,
    assignments: 1,
    brief: long("brief"),
    latestReport: { state: "done", receivedAt: T0, text: long("report"), evidence: long("evidence") },
    outcome: { state: "done", endedAt: T0, text: long("outcome") },
    questions: [{ id: "q1", blocking: false, askedAt: T0, text: long("question") }],
  } as never, T0);
  for (const mark of ["brief", "report", "evidence", "outcome", "question"]) assert.ok(text.includes(`end-of-${mark}`), `${mark} reaches Main whole`);
  assert.equal(text.split("\n").length, 9, "each field keeps its own line: a newline inside a text does not start a new one");
});

test("TL10: the plain text carries the plan card, its criteria and the waiting proposal", () => {
  const card = {
    rev: 2,
    state: "approved",
    approval: "off",
    approvedBy: "owner",
    title: "Remove the sidebar",
    goal: "Remove the Workspace sidebar from the console",
    inputs: ["the brief"],
    deliverables: [{ path: "packages/console/src/app.tsx", kind: "file", mustExist: true }],
    stop: "no Workspace entry is left",
    criteria: [
      { id: "C1", statement: "the static checks pass", kind: "command", check: { cmd: ["true"] }, required: true, status: "met" },
      { id: "C2", statement: "a screenshot", kind: "owner", check: { evidence: "png" }, required: false, status: "pending" },
    ],
    nonGoals: [],
    assumptions: [],
    risks: [],
    verification: [],
  };
  const view = {
    ticketId: "350a66e0c3d485f6",
    displayId: "remove-sidebar-350a66e0c3d485f6",
    status: "working",
    title: "Remove the sidebar",
    stage: "open",
    startThread: undefined,
    threads: [],
    startedAt: T0,
    updatedAt: T0,
    assignments: 1,
    brief: "Remove the Workspace sidebar",
    questions: [],
  };
  const withCard = formatTicket({ ...view, plan: card } as never, T0);
  const parsedCard = parseTicketDetail(withCard).plan;
  assert.deepEqual(
    parsedCard && { ticket: parsedCard.ticketId, rev: parsedCard.rev, state: parsedCard.state, by: parsedCard.approvedBy },
    { ticket: "350a66e0c3d485f6", rev: 2, state: "approved", by: "owner" },
  );
  assert.deepEqual(
    parsedCard?.criteria.map((item) => [item.id, item.kind, item.required, item.status]),
    [["C1", "command", true, "met"], ["C2", "owner", false, "pending"]],
  );
  assert.ok(withCard.includes("plan: 350a66e0c3d485f6 rev 2 approved by owner"));
  assert.ok(withCard.includes("  criterion C1 (command, required): met; the static checks pass"));
  assert.ok(withCard.includes("  criterion C2 (owner, optional): pending; a screenshot"));
  assert.ok(withCard.includes("  deliverables: packages/console/src/app.tsx (file)"));
  assert.ok(!withCard.includes("plan proposal:"));

  const proposed = { ...card, rev: 3, state: "proposed", approvedBy: undefined };
  const withProposal = formatTicket({ ...view, plan: card, planProposal: proposed } as never, T0);
  const parsed = parseTicketDetail(withProposal);
  assert.equal(parsed.plan?.rev, 2);
  assert.equal(parsed.planProposal?.rev, 3);
  assert.equal(parsed.planProposal?.state, "proposed");
  assert.ok(withProposal.includes("plan proposal: 350a66e0c3d485f6 rev 3 proposed"));
  assert.ok(withProposal.includes("plan: 350a66e0c3d485f6 rev 2 approved by owner"), "the effective card stays first");

  // The gate-off completion (issue 222's recording mode) names what failed, so the outcome is never read as verified.
  const recorded = formatTicket(
    {
      ...view,
      plan: card,
      outcome: { state: "ready", text: "done", endedAt: T0, unverified: [{ id: "C1", text: "the static checks pass", detail: "exit 1, expected 0" }] },
    } as never,
    T0,
  );
  assert.ok(recorded.includes("unverified (failed criteria: C1 — exit 1, expected 0)"));

  const plain = formatTicket({ ...view } as never, T0);
  assert.ok(!plain.includes("plan:"), "a Ticket without a card reads no plan lines");
});
