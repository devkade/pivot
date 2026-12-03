import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message, SystemMessage, UserMessage } from "@earendil-works/pi-ai";
import type { GenerationHooks, ToolExecutionApi } from "@earendil-works/pi-durable";
import { threadKey } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import fc from "fast-check";
import type { TicketView } from "../src/api.ts";
import { CTX } from "../src/ctx.ts";
import { createInstructionsNoticeHook } from "../src/instructions-notice.ts";
import { instructionsUpdatedText } from "../src/messages.ts";
import type { Runtime } from "../src/runtime-context.ts";
import { createCoreExtensions } from "../src/tools.ts";
import { say, scripted, SOURCE, withPivot } from "./kit.ts";
import { parseTicketDetail } from "./read-format.ts";

const updates = fc.array(fc.boolean(), { maxLength: 4 });
const noticeGroups = fc.array(fc.record({ multipart: fc.boolean(), updates }), { maxLength: 5 });

function instruction(timestamp: number, quote: boolean): SystemMessage {
  return { role: "system", content: "", timestamp, sections: { instructions: quote ? `# Instance context\n\nRule ${timestamp}` : `Rule ${timestamp}` } };
}

test("3168436b: each instructions notice annotates its preceding user message without changing history", async () => {
  const { beforeRequest } = createInstructionsNoticeHook().handlers as Pick<GenerationHooks, "beforeRequest">;
  await fc.assert(fc.asyncProperty(updates, noticeGroups, async (beforeUser, groups) => {
    const input: Message[] = [instruction(0, true)];
    for (const [index, quote] of beforeUser.entries()) input.push(instruction(index + 1, quote));
    const expected = [...input];
    for (const { multipart, updates } of groups) {
      const timestamp = input.length;
      const text = `Person ${timestamp}`;
      const parts: Exclude<UserMessage["content"], string> = [
        { type: "text", text },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
      ];
      const user: UserMessage = { role: "user", content: multipart ? parts : text, timestamp };
      const system: SystemMessage = { role: "system", content: "Unrelated update", timestamp: timestamp + 1 };
      const changes = updates.map((quote, index) => instruction(timestamp + 2 + index, quote));
      const notices = updates.map((quote, index) => `\n\n[pivot] ${instructionsUpdatedText()}${quote ? `\n\n# Instance context\n\nRule ${timestamp + 2 + index}` : ""}`);
      input.push(user, system, ...changes);
      expected.push({ ...user, content: multipart ? [...parts, ...notices.map((text) => ({ type: "text" as const, text }))] : text + notices.join("") }, system, ...changes);
    }
    const snapshot = structuredClone(input);
    for (let attempt = 0; attempt < 2; attempt++) {
      const request = await beforeRequest({ messages: input }, {} as never, CTX);
      assert.deepEqual(input, snapshot, "the stored history remains intact");
      assert.deepEqual(request?.messages ?? input, expected, "only the intended user messages acquire notices");
    }
  }), { seed: 3168436, examples: [[[], [{ multipart: false, updates: [false] }]], [[true], [{ multipart: true, updates: [true, false] }, { multipart: false, updates: [] }]]] });
});

function mainTool(name: string, runtime: Pick<Runtime, "now" | "timeZone"> & { api: Partial<Runtime["api"]> }) {
  const tool = createCoreExtensions(() => runtime as Runtime, {} as never).main.tools?.find((tool) => tool.name === name);
  assert.ok(tool);
  return tool;
}

const longField = fc.tuple(
  fc.constantFrom("a", "한", "e\u0301", "👩‍💻"),
  fc.integer({ min: 1201, max: 2500 }),
  fc.constantFrom("\n", "\r\n\t", "  ", "\u2028\u00a0"),
);

test("e6258d14: read_tickets returns whole Unicode text fields on individual lines", async () => {
  await fc.assert(fc.asyncProperty(fc.array(longField, { minLength: 5, maxLength: 5 }), async (fields) => {
    const names = ["brief", "report", "evidence", "outcome", "question"];
    const raw = fields.map(([word, size, separator], index) => `\t${names[index]}${separator}${word.repeat(size)}${separator}end\r\n`);
    const expected = fields.map(([word, size], index) => `${names[index]} ${word.repeat(size)} end`);
    const view: TicketView = {
      ticketId: "t-1", displayId: "sample-t-1", title: "sample", stage: "completed", status: "completed",
      start: { source: SOURCE, triggerId: "m1", index: 0 }, startThread: threadKey("fake:thread"), threads: [],
      startedAt: 0, updatedAt: 1, assignments: 1, brief: raw[0]!,
      latestReport: { ticketId: "t-1", state: "ready", receivedAt: 1, text: raw[1]!, evidence: raw[2]! },
      outcome: { state: "ready", endedAt: 1, text: raw[3]! },
      questions: [{ id: "q1", blocking: false, askedAt: 0, text: raw[4]! }],
    };
    const tool = mainTool("read_tickets", { now: () => 1, timeZone: "UTC", api: { read: (async () => view) as Runtime["api"]["read"] } });
    const result = await tool.execute({ ticketId: view.ticketId }, {} as never, CTX);
    assert.ok("output" in result);
    const output = result.output?.[0];
    assert.ok(output?.type === "text");
    const detail = parseTicketDetail(output.text);
    assert.deepEqual([detail.brief, detail.latestReport?.text, detail.evidence, detail.outcome?.text, detail.questions[0]?.text], expected);
  }), { seed: 625814 });
});

test("9447a59c: reply replays reuse a Receipt and distinct calls or tasks send separate posts", { timeout: 30_000 }, async () => {
  await withPivot({ main: scripted(() => say("")), executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: "Hello", addressed: false });
    await probe.mainIdle();
    const tool = mainTool("reply", { now: () => 0, timeZone: "UTC", api: { reply: (input) => core.reply(input) } });
    let firstTaskId = 0;
    await fc.assert(fc.asyncProperty(fc.nat(), fc.integer({ min: 1, max: 5 }), async (providerId, gap) => {
      firstTaskId += 10;
      const firstCall = `call-${providerId}`;
      const distinct = [
        { taskId: firstTaskId, callId: firstCall, text: "first reply" },
        { taskId: firstTaskId + gap, callId: firstCall, text: "same call id, different task" },
        { taskId: firstTaskId, callId: `other-${providerId}`, text: "different call id, same task" },
      ];
      const before = messenger.sent.length;
      const invoke = ({ taskId, callId, text }: typeof distinct[number]) => tool.execute({ threadKey: messenger.channel, text }, {
        taskId, callId, commit: async () => undefined,
      } as unknown as ToolExecutionApi, CTX);
      const results = await Promise.all(distinct.map(invoke));
      assert.deepEqual(await Promise.all(distinct.map(invoke)), results);
      const posts = messenger.sent.slice(before);
      assert.deepEqual(posts.map((post) => post.text).sort(), distinct.map(({ text }) => text).sort());
      assert.equal(new Set(posts.map(({ messageId }) => messageId)).size, distinct.length);
    }), { seed: 944759, numRuns: 12 });
  });
});
