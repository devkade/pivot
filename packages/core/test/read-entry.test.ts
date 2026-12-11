// `read_entry`: Main reads one entry of its own transcript by the id a trigger card names, also after a compaction or a
// `/clear` took the entry out of its context. The tool is Main-only, so it is driven through a scripted Main (`CALL:`).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationEntry } from "../src/api.ts";
import type { EntryWindow } from "../src/entries.ts";
import { CARD_TEXT_MAX } from "../src/messages.ts";
import { formatEntryWindow, TOOL_OUTPUT_MAX } from "../src/view-text.ts";
import { ON_REQUEST, withCompaction, COMPACTING, type CompactionWorld } from "./compaction-kit.ts";
import { withReads, type ReadWorld } from "./read-kit.ts";
import { withTimeout } from "./kit.ts";

const LONG = { timeout: 180_000 };

// The newest entry of one kind in Main's conversation: what a person just said arrives as the newest `trigger`.
async function newestEntryId(world: ReadWorld, kind: string): Promise<number> {
  const page = await world.pivot.core.entries({ conversation: "main" });
  const found = page.items.find((entry) => entry.kind === kind);
  assert.ok(found, `Main's conversation holds a ${kind} entry`);
  return Number(found.id);
}

// The same call in a compaction world, whose Main is the status script but still answers `CALL:`.
async function callTool(world: CompactionWorld, tool: string, args: Record<string, unknown>): Promise<string> {
  const before = world.main.readResults.length;
  await world.messenger.emit({ text: `CALL:${tool} ${JSON.stringify(args)}`, addressed: true });
  await withTimeout(world.main.whenReadResults(before + 1), `the ${tool} result`);
  await withTimeout(world.pivot.probe.mainIdle(), `Main to finish the ${tool} call`);
  return world.main.readResults[before]!;
}

test("RE1: the formatter draws one entry the way the console does, and clips a neighbour to one line", () => {
  const at = 1_700_000_000_000;
  const lines: ConversationEntry[] = [
    { id: "12.0", at, kind: "thinking", text: "they want the config one" },
    { id: "12.1", at, kind: "assistant", text: "line one\nline two", model: "faux/one" },
    { id: "12.2", at, kind: "tool_call", text: "", tool: "read", args: '{"path":"a.ts"}', callId: "c1" },
  ];
  const window: EntryWindow = {
    found: true,
    entries: [
      { id: "11", lines: [{ id: "11", at, kind: "report", text: "relay lines", report: { state: "ready", text: "the Executor's own words", evidence: "npm test: 12 pass" } }] },
      { id: "12", lines },
    ],
  };
  const text = formatEntryWindow(window, 12, "UTC");
  const blocks = text.split("\n\n");
  assert.equal(
    blocks[0],
    "entry 11 report 2023-11-14T22:13:20.000Z\nthe Executor's own words\nevidence: npm test: 12 pass",
    "a neighbour is drawn as the console draws it, with the Report's own words and not the relay lines",
  );
  assert.equal(
    blocks[1],
    [
      "entry 12 assistant 2023-11-14T22:13:20.000Z",
      "thinking: they want the config one",
      "line one\nline two",
      'tool_call read {"path":"a.ts"}',
    ].join("\n"),
    "the entry asked for is whole, headed by what it is rather than by its first part, and labelled only where a turn has more than one part",
  );
  const neighbour = "y".repeat(CARD_TEXT_MAX + 20);
  const cut = formatEntryWindow(
    {
      found: true,
      entries: [
        { id: "9", lines: [{ id: "9", at, kind: "assistant", text: `first\nsecond ${neighbour}` }] },
        { id: "12", lines: [{ id: "12", at, kind: "trigger", text: "the one I mean" }] },
      ],
    },
    12,
    "UTC",
  );
  const cutBlocks = cut.split("\n\n");
  assert.equal(cutBlocks.length, 2, "a neighbour is one block");
  assert.ok(!cut.includes("\nsecond"), "and its newline is flattened into the one line");
  assert.ok(cutBlocks[0]!.split("\n")[1]!.endsWith("..."), "cut to one line");
  // A turn that only called tools is still an assistant entry, not a `tool_call` one.
  const callsOnly = formatEntryWindow(
    { found: true, entries: [{ id: "12", lines: [{ id: "12.0", at, kind: "tool_call", text: "", tool: "reply", args: "{}", callId: "c9" }] }] },
    12,
    "UTC",
  );
  assert.match(callsOnly.split("\n")[0]!, /^entry 12 assistant /, "headers name the entry, not its first part");

  // The budget is spent on the entry asked for: five long neighbours cannot cut it or hide behind its own cut.
  const turn = (id: number): { id: string; lines: ConversationEntry[] } => ({
    id: String(id),
    lines: Array.from({ length: 8 }, (_, part) => ({ id: `${id}.${part}`, at, kind: "assistant" as const, text: (id === 12 ? "z" : "y").repeat(150), model: "faux/one" })),
  });
  const crowded = formatEntryWindow({ found: true, entries: [9, 10, 11, 12, 13, 14, 15].map(turn) }, 12, "UTC");
  assert.equal(crowded.split("z".repeat(150)).length - 1, 8, "the entry asked for comes back whole, all eight of its parts");
  assert.ok(crowded.includes("entry 12 assistant"), "and still opens with its own header");
  assert.ok(!crowded.includes("entry 9 assistant"), "the farthest neighbours are the ones the room went without");
  assert.ok(crowded.length <= TOOL_OUTPUT_MAX, `${crowded.length} characters`);
});

test("RE2: read_entry reads a person's message whole, newlines and all", LONG, async () => {
  await withReads({}, async (world) => {
    const said = "the config one, please\nsecond line is here";
    await world.pivot.messenger.emit({ text: said, addressed: true });
    await withTimeout(world.pivot.probe.mainIdle(), "Main to answer");
    const entryId = await newestEntryId(world, "trigger");

    const text = await world.call("read_entry", { entryId });
    const [head, ...body] = text.split("\n");
    assert.match(head!, new RegExp(`^entry ${entryId} trigger \\d{4}-\\d{2}-\\d{2}T`));
    assert.equal(body.join("\n"), said, "the person's text comes back verbatim");
    world.release();
  });
});

test("RE3: an id from a Ticket's Executor conversation, and an id nothing wrote, are both refused", LONG, async () => {
  await withReads({}, async (world) => {
    const { ticketId } = await world.ticket("RE3 ticket work");
    const theirs = await world.pivot.core.entries({ conversation: { ticketId } });
    assert.ok(theirs.items.length > 0, "the Executor's conversation has entries of its own");

    const foreign = await world.call("read_entry", { entryId: Number(theirs.items[0]!.id) });
    assert.equal(
      foreign,
      `unknown_entry: no entry ${Number(theirs.items[0]!.id)} in Main's own conversation (an id from a Ticket's Executor conversation, or a platform message id, is not one)`,
      "ids are global, so a Ticket's entry is a gap here, and the refusal says what an entry id is not",
    );
    assert.match(await world.call("read_entry", { entryId: 999_999 }), /^unknown_entry: no entry 999999 in Main's own conversation \(/);
    world.release();
  });
});

test("RE4: around counts entries on each side across id gaps, and only the entry asked for is whole", LONG, async () => {
  await withReads({}, async (world) => {
    const long = "the long one ".repeat(30);
    await world.pivot.messenger.emit({ text: long, addressed: true });
    await withTimeout(world.pivot.probe.mainIdle(), "Main to answer the long message");
    // A Ticket's Executor writes entries of its own with ids inside Main's range, so Main's ids have gaps.
    await world.ticket("RE4 ticket work");
    await world.pivot.messenger.emit({ text: "the one I mean", addressed: true });
    await withTimeout(world.pivot.probe.mainIdle(), "Main to answer the second message");
    const entryId = await newestEntryId(world, "trigger");

    const window = await world.call("read_entry", { entryId, around: 4 });
    const blocks = window.split("\n\n");
    const blockIds = blocks.map((block) => Number(/^entry (\d+) /.exec(block)![1]));
    const at = blockIds.indexOf(entryId);
    // Every entry of Main's conversation, oldest first, by stored entry id: a part id such as "12.1" names entry 12.
    const stored = (await world.pivot.core.entries({ conversation: "main" })).items.map((entry) => Number(String(entry.id).split(".")[0]));
    const ids = [...new Set(stored)].sort((a, b) => a - b);
    const older = ids.filter((id) => id < entryId);
    const newer = ids.filter((id) => id > entryId);
    assert.equal(at, Math.min(older.length, 4), "four entries at most on the older side, oldest first");
    assert.deepEqual(blockIds.slice(0, at), older.slice(Math.max(0, older.length - 4)));
    const after = blockIds.slice(at + 1);
    assert.ok(after.length > 0 && after.length <= 4, "and at most four on the newer side");
    assert.deepEqual(after, newer.slice(0, after.length), "in order, the newest side truncated rather than the oldest");
    // The Ticket wrote entries with ids between Main's, so the window skipped ids and still kept its four entries.
    assert.ok(older.length + newer.length + 1 > blockIds.length, "the window is shorter than the id range it covers");
    const spanned = blockIds.at(-1)! - blockIds[0]! + 1;
    assert.ok(spanned > blockIds.length, `ids ${blockIds[0]}..${blockIds.at(-1)} hold ${blockIds.length} entries, so a gap was crossed`);
    // The entry the call was for comes back whole, and the neighbours do not: RE1 pins how a neighbour is cut.
    assert.ok(window.includes("the one I mean"), "the text of the entry asked for is there");
    assert.ok(!window.includes(long), "a long neighbour elsewhere in the window is not returned whole");

    const alone = await world.call("read_entry", { entryId });
    assert.equal(alone.split("\n\n").length, 1, "without around there is only the entry");
    world.release();
  });
});

test("RE5: the entry is readable after a compaction marker and after a /clear, unchanged", LONG, async () => {
  await withCompaction(COMPACTING, async (world) => {
    const said = "keep this exactly: the config one";
    await world.post(said);
    const page = await world.pivot.core.entries({ conversation: "main" });
    const entryId = Number(page.items.find((entry) => entry.kind === "trigger")!.id);
    const before = await callTool(world, "read_entry", { entryId });
    assert.equal(before.split("\n").slice(1).join("\n"), said);

    await world.driveUntilCompactions(1);
    const compacted = await callTool(world, "read_entry", { entryId });
    assert.equal(compacted, before, "a compaction marker leaves the entries below it readable and identical");

    const cleared = await world.pivot.core.clearMain({ requestId: "re5" });
    assert.equal(cleared.result, "cleared");
    assert.equal(await callTool(world, "read_entry", { entryId }), before, "a reset too");
  });
});

test("RE6: the reset entry itself is readable, so Main can see where the session started over", LONG, async () => {
  await withCompaction(ON_REQUEST, async (world) => {
    await world.fill(2);
    await world.pivot.core.clearMain({ requestId: "re6" });
    const page = await world.pivot.core.entries({ conversation: "main" });
    const reset = page.items.find((entry) => entry.kind === "reset");
    assert.ok(reset, "the divider is in the transcript");
    const text = await callTool(world, "read_entry", { entryId: Number(reset.id) });
    assert.match(text, new RegExp(`^entry ${reset.id} reset `), "the header names the reset, not its model-facing header text");
    assert.equal(text.split("\n").length, 1, "and the entry itself draws no transcript line");
  });
});
