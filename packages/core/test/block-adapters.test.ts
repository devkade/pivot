// The contract from #300: pi, Claude Code and Codex fixtures, each through its own adapter, produce the same block
// sequence shape. The content is synthetic: a sentence, a GFM table and a mermaid fence.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BlockEvent } from "@pivot/extension-api";
import { claudeCodeSnapshots, codexSnapshots, piSnapshots, type AdapterContext, type ClaudeEvent, type PiEvent } from "../src/block-adapters.ts";
import { BlockStream, type OutputSnapshot } from "../src/block-stream.ts";

const CONTEXT: AdapterContext = { conversation: "main", gen: "g", at: 42 };
const ANSWER = "Here is the table.\n\n| name | value |\n| --- | --- |\n| alpha | 1 |\n\n```mermaid\ngraph TD; A-->B\n```";

function eventsOf(snapshots: readonly (OutputSnapshot | undefined)[]): BlockEvent[] {
  const stream = new BlockStream(CONTEXT.conversation);
  const events: BlockEvent[] = [];
  for (const snapshot of snapshots) events.push(...stream.update(snapshot));
  events.push(...stream.update(undefined));
  return events;
}

interface BlockShape {
  readonly id: string;
  readonly index: number;
  readonly kind: string;
  text: string;
  closed: boolean;
}

/** The blocks the events leave behind, with deltas folded in: what the sequence means, not how many frames said it. */
function shapeOf(events: readonly BlockEvent[]): { readonly blocks: BlockShape[]; readonly ended: readonly string[] | undefined } {
  const blocks = new Map<string, BlockShape>();
  let ended: readonly string[] | undefined;
  for (const event of events) {
    if (event.type === "generation.end") {
      ended = event.entryIds;
      continue;
    }
    if (event.type === "block.open") {
      blocks.set(event.id, { id: event.id, index: event.index, kind: event.kind, text: "", closed: false });
      continue;
    }
    const block = blocks.get(event.id);
    if (block === undefined) continue;
    if (event.type === "block.delta") block.text += event.text;
    else {
      if (event.text !== undefined) block.text = event.text;
      block.closed = true;
    }
  }
  return { blocks: [...blocks.values()], ended };
}

function piFixture(text: string): PiEvent[] {
  const chunks = text.match(/.{1,17}/gs) ?? [];
  return [
    { type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } },
    ...chunks.map((delta) => ({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta } })),
    { type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: text } },
    { type: "turn_end" },
  ];
}

function claudeFixture(text: string): ClaudeEvent[] {
  const chunks = text.match(/.{1,11}/gs) ?? [];
  return [
    { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } },
    ...chunks.map((chunk) => ({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunk } } })),
    { type: "stream_event", event: { type: "content_block_stop", index: 0 } },
    // The whole assistant message repeats what the stream said; it must not be mapped twice.
    { type: "assistant", message: { content: [{ type: "text", text }] } },
    { type: "result" },
  ];
}

test("pi, Claude Code and Codex fixtures produce the same block sequence shape", () => {
  const pi = shapeOf(eventsOf(piSnapshots(piFixture(ANSWER), CONTEXT)));
  const claude = shapeOf(eventsOf(claudeCodeSnapshots(claudeFixture(ANSWER), CONTEXT)));
  const codex = shapeOf(eventsOf(codexSnapshots([{ type: "item.completed", item: { type: "agent_message", text: ANSWER } }, { type: "turn.completed" }], CONTEXT)));
  assert.deepEqual(claude, pi, "Claude Code maps onto the same blocks as pi");
  assert.deepEqual(codex, pi, "Codex maps onto the same blocks as pi");
  assert.deepEqual(
    pi.blocks.map((block) => [block.kind, block.closed]),
    [
      ["text", true],
      ["text", true],
      ["text", true],
    ],
    "the sentence, the table and the fence are three closed text blocks",
  );
  assert.match(pi.blocks[1]?.text ?? "", /\| alpha \| 1 \|/);
  assert.match(pi.blocks[2]?.text ?? "", /^```mermaid/);
  assert.deepEqual(pi.ended, [], "each fixture ends its generation with no committed entries");
});

test("a tool call maps to the same block in pi and Claude Code, with its name and no arguments", () => {
  const pi = shapeOf(
    eventsOf(
      piSnapshots(
        [
          { type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, id: "call-1", toolName: "read" } },
          { type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: '{"path":' } },
          { type: "message_update", assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: { name: "read", id: "call-1" } } },
        ],
        CONTEXT,
      ),
    ),
  );
  const claude = shapeOf(
    eventsOf(
      claudeCodeSnapshots(
        [
          { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call-1", name: "read" } } },
          { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", text: '{"path":' } } },
          { type: "stream_event", event: { type: "content_block_stop", index: 0 } },
        ],
        CONTEXT,
      ),
    ),
  );
  assert.deepEqual(claude, pi);
  assert.deepEqual(pi.blocks, [{ id: "g#0", index: 0, kind: "tool_call", text: "read", closed: true }]);
});

test("a report tool call is a report in both adapters", () => {
  const pi = shapeOf(eventsOf(piSnapshots([{ type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, id: "call-2", toolName: "report" } }], CONTEXT)));
  const claude = shapeOf(eventsOf(claudeCodeSnapshots([{ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call-2", name: "report" } } }], CONTEXT)));
  assert.deepEqual(claude, pi);
  assert.equal(pi.blocks[0]?.kind, "report");
});

test("a Claude Code tool result is a closed result block that pairs with its call", () => {
  const shape = shapeOf(
    eventsOf(
      claudeCodeSnapshots(
        [
          { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call-3", name: "bash" } } },
          { type: "stream_event", event: { type: "content_block_stop", index: 0 } },
          { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call-3", content: "exit 1", is_error: true }] } },
        ],
        CONTEXT,
      ),
    ),
  );
  assert.deepEqual(shape.blocks[1], { id: "g#1", index: 1, kind: "tool_result", text: "exit 1", closed: true });
});

test("a Claude Code run without partial messages maps the whole assistant message once", () => {
  const claude = shapeOf(eventsOf(claudeCodeSnapshots([{ type: "assistant", message: { content: [{ type: "text", text: ANSWER }] } }], CONTEXT)));
  const codex = shapeOf(eventsOf(codexSnapshots([{ type: "item.completed", item: { type: "agent_message", text: ANSWER } }], CONTEXT)));
  assert.deepEqual(claude, codex);
});
