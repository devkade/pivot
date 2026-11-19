import assert from "node:assert/strict";
import { test } from "node:test";
import { titleOf } from "../src/messages.ts";
import { ticketIdFrom } from "../src/slug.ts";
import { waitStatus } from "./attention-kit.ts";
import { parseReportLines } from "./follow-format.ts";
import { periodsSettled, post } from "./follow-kit.ts";
import { parseReport } from "./kit.ts";
import { parseTicketDetail, parseTicketList } from "./read-format.ts";
import { sharedParts, ticketsOf, withReads } from "./read-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";
import { faultedTicket } from "./stop-kit.ts";

const matches = (texts: readonly string[], pattern: RegExp): Set<string> => new Set(texts.flatMap((text) => [...text.matchAll(pattern)].map((match) => match[1]!)));

test("RI1: the Report relay carries a title: line between status: and threads: (still the last line); the fault relay ends with it", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const brief = "Report title check";
    const { ticketId } = await world.ticket(brief, "attention");
    const relay = world.main.calls.map((call) => call.text).find((text) => parseReport(text)?.ticketId === ticketId);
    assert.ok(relay, "Main saw the Report");
    const lines = relay.split("\n");
    const status = lines.findIndex((line) => line.startsWith("status: "));
    assert.ok(status > 0);
    assert.equal(lines[status + 1], `title: ${titleOf(brief)}`);
    assert.ok(lines.at(-1)!.startsWith("threads: "), "threads: is still the last line");
    assert.equal(lines.length, status + 3);
    assert.equal(parseReportLines(relay).title, titleOf(brief));
    assert.equal(parseReport(relay)?.body, "did the easy part", "the old parser still reads the first two lines");
    world.release();
  });

  const faulted = await faultedTicket();
  const fault = faulted.main.calls.map((call) => call.text).find((text) => text.startsWith("[fault ticket"));
  assert.ok(fault, "Main was told about the fault");
  const { pivot } = await faulted.open();
  try {
    const view = await pivot.core.read({ kind: "ticket", ticketId: faulted.ticketId });
    assert.ok(view);
    const lines = fault.split("\n");
    assert.equal(lines[0], `[fault ticket ${view.displayId}] reply in thread ${view.startThread}`, "the header names the Ticket as a person reads it, and ends in its id");
    assert.ok(view.displayId.endsWith(faulted.ticketId));
    assert.equal(lines.length, 3);
    assert.equal(lines[2], `title: ${view.title}`);
  } finally {
    await pivot.stop();
  }
});

test("RI2: every id a relay or a read tool shows is accepted by a tool that takes it", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, main, telemetry } = world;
    const brief = "NEW: Draft the annual plan";
    world.kinds.set(brief, "attention");
    await pivot.messenger.emit({ text: brief, addressed: true });
    const created = /^ticket (\S+) created; its thread is (\S+);/.exec(await main.whenResult((text) => text.startsWith("ticket ")));
    assert.ok(created);
    const [, shown, thread] = created as unknown as [string, string, string];
    // The result names the Ticket `<slug>-<ticketId>`: the title, kebab-cased, then the id the core keys on.
    assert.equal(shown, `new-draft-${ticketIdFrom(shown)}`, "the first two words of the title, then the id");
    const ticketId = ticketIdFrom(shown);

    await waitStatus(pivot, telemetry, ticketId, "attention");
    await pivot.probe.mainIdle();
    const report = main.calls.map((call) => call.text).find((text) => parseReport(text)?.ticketId === ticketId)!;
    const [question] = parseReportLines(report).questions;
    assert.ok(question, "the Report relay names the question");

    const detail = parseTicketDetail(await world.call("read_ticket", { ticketId }));
    assert.deepEqual(
      detail.questions.map((item) => item.id),
      [question.id],
      "read_ticket shows the same question id",
    );

    await post(pivot, thread, `ASK:${ticketId}:${question.id} yes, after 2020 only`);
    await main.whenResult((text) => text.includes(`answered ${question.id}`));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the answered Ticket to end");
    await post(pivot, thread, `PLAIN:${ticketId} one more thing`);
    await main.whenResult((text) => text.includes("resumed; it is open again"));
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed Ticket to end");

    const stopTarget = await world.ticket("Stop target", "working");
    assert.equal((await pivot.core.stop({ ticketId: stopTarget.ticketId })).result, "stopped");
    await pivot.probe.mainIdle();

    const seen = [...main.calls.map((call) => call.text), ...main.results];
    // Every id a relay or a result showed: `<slug>-<ticketId>`, or the bare id for a Ticket whose title left no slug.
    const ids = matches(seen, /\bticket ([0-9a-z-]*?[0-9a-f]{16})\b/g);
    assert.ok(ids.has(shown), "the create_ticket result's slug-id is in there");
    for (const id of ids) {
      const detail = parseTicketDetail(await world.call("read_ticket", { ticketId: id }));
      assert.equal(detail.ticketId, ticketIdFrom(id), "read_ticket accepts every ticket id shown, slug-id or bare");
      assert.ok(id.endsWith(detail.ticketId), `the id shown ends in the bare id: ${id}`);
      // The bare id is what documents, filenames and work directories carry: a tool still takes it.
      const bare = parseTicketDetail(await world.call("read_ticket", { ticketId: ticketIdFrom(id) }));
      assert.deepEqual(bare, detail, "the bare id and the slug-id name the same Ticket");
    }

    const threads = matches(seen, /\b(?:in|reply in|is) thread (\S+?)(?=[;,\s]|$)/g);
    assert.ok(threads.has(thread));
    for (const key of threads) {
      assert.ok(parseTicketList(await world.call("find_tickets", { threadKey: key })).shown >= 0, `find_tickets accepts ${key}`);
      const sent = await world.call("reply", { threadKey: key, text: "ping" });
      assert.match(sent, /^message \S+ is (sent|pending)$/, `reply accepts ${key}`);
    }
    world.release();
  });
});

test("RI3: after a reopen on the same storage the ids, titles, question ids and start times are the same", TEST_OPTIONS, async () => {
  const parts = sharedParts();
  let before: Awaited<ReturnType<typeof ticketsOf>> | undefined;
  let questionIds: string[] = [];
  await withReads({ parts }, async (world) => {
    const asking = await world.ticket("Persist the question", "attention");
    await world.ticket("Persist the result", "completed");
    before = await ticketsOf(world.pivot);
    questionIds = (await world.pivot.core.read({ kind: "ticket", ticketId: asking.ticketId }))!.questions.map((question) => question.id);
    assert.equal(before.total, 2);
    assert.equal(questionIds.length, 1);
  });

  await withReads({ parts: { ...parts, messenger: parts.messenger.restart() } }, async (world) => {
    const after = await ticketsOf(world.pivot);
    assert.deepEqual(after, before);
    assert.deepEqual(
      after.items.flatMap((item) => item.questions.map((question) => question.id)),
      questionIds,
    );
    const view = await world.pivot.core.read({ kind: "ticket", ticketId: after.items.find((item) => item.status === "attention")!.ticketId });
    assert.equal(view?.title, "Persist the question");
  });
});

test("RI4: the create_ticket result keeps its old prefix, ends with title \"<title>\", then points at the thread to reply in", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, main, telemetry } = world;
    const brief = "NEW: Name this ticket";
    world.kinds.set(brief, "working");
    await pivot.messenger.emit({ text: brief, addressed: true });
    const result = await main.whenResult((text) => text.startsWith("ticket "));
    const old = /^ticket (\S+) created; its thread is (\S+?);/.exec(result);
    assert.ok(old, "the earlier prefix parses as before");
    const full = /^ticket (\S+) created; its thread is (\S+); title (".*")\nreply in \S+ with one line before anything else, as the tool's description says\.$/.exec(result);
    assert.ok(full, result);
    assert.equal(full[1], `new-name-${ticketIdFrom(full[1]!)}`, "the result's id is the title's slug plus the id");
    const view = await pivot.core.read({ kind: "ticket", ticketId: ticketIdFrom(full[1]!) });
    assert.equal(view?.title, JSON.parse(full[3]!) as string);
    assert.equal(view?.title, titleOf(brief));
    world.release();
  });
});
