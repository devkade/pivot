import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { BlockEvent } from "@pivot/extension-api";
import { CoreError, type ConversationEntry, type PartialAnswer } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, deferred, mainThatAnswersInText, observedTelemetry, parseTrigger, say, scripted, withPivot, withTimeout, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
// Longer than the 8000 characters entries used to cut at (the 2026-11-13 bug): it must come back whole.
const LONG = "x".repeat(9000);

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-entries-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function countingStorage(base: Storage) {
  const commits: string[][] = [];
  const storage = new Proxy(base, {
    get(target, property) {
      if (property === "commit") {
        return (batches: readonly (readonly { type: string }[])[], receive: never, context: never) => {
          commits.push(batches.flat().map((write) => write.type));
          return target.commit(batches as never, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;
  return { storage, commits };
}

const builtinExec = () =>
  scripted((last) => (last.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: LONG, evidence: "cat hello.txt printed hi" })));

const rawId = (entry: ConversationEntry): number => Number(entry.id.split(".")[0]);

test("entries pages a conversation newest first and a Ticket's Executor conversation is read after it ended", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec: builtinExec(), builtin, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();

      const all = await core.entries({ conversation: "main", limit: 200 });
      assert.equal(all.next, undefined, "everything fits one page");
      const kinds = new Set(all.items.map((entry) => entry.kind));
      for (const kind of ["trigger", "assistant", "tool_call", "tool_result", "report"] as const) assert.ok(kinds.has(kind), `main has a ${kind} entry`);
      assert.ok(all.items[0]!.kind === "assistant" && all.items[0]!.text.includes("The result:"), "newest first: Main's plain-text answer");
      assert.ok(all.items.some((entry) => entry.kind === "tool_call" && entry.tool === "create_ticket" && entry.args?.includes("triggerRef")));
      assert.ok(all.items.some((entry) => entry.kind === "tool_result" && entry.tool === "create_ticket"));
      assert.deepEqual(
        all.items.map(rawId),
        [...all.items.map(rawId)].sort((a, b) => b - a),
        "entry ids fall as the page goes on",
      );

      const paged: ConversationEntry[] = [];
      let before: string | undefined;
      let pages = 0;
      do {
        const page = await core.entries({ conversation: "main", limit: 2, ...(before === undefined ? {} : { before }) });
        paged.push(...page.items);
        before = page.next;
        pages += 1;
      } while (before !== undefined);
      assert.ok(pages > 1, "a small limit takes several pages");
      assert.deepEqual(paged, all.items, "the pages add up to the whole conversation, with no gap and no repeat");

      assert.equal((await core.read({ kind: "ticket", ticketId }))?.stage, "completed");
      const executor = await core.entries({ conversation: { ticketId }, limit: 200 });
      const report = executor.items.find((entry) => entry.kind === "tool_call" && entry.tool === "report");
      assert.ok(report, "the Executor's report call is in its conversation");
      assert.ok(report.args?.includes(LONG), "args hold a 9000-character report whole");
      const mainReport = all.items.find((entry) => entry.kind === "report");
      assert.ok(mainReport?.text.includes(LONG), "Main's report entry holds the 9000-character text whole, not cut at 8000");
      const ticketView = await core.read({ kind: "ticket", ticketId });
      assert.deepEqual(
        { state: mainReport?.report?.state, text: mainReport?.report?.text, evidence: mainReport?.report?.evidence, ticketId: mainReport?.report?.ticketId },
        { state: "ready", text: LONG, evidence: "cat hello.txt printed hi", ticketId },
        "the Report's own fields, apart from Main's relay lines",
      );
      assert.equal(mainReport?.report?.surface?.messages.length, 3, "the Report carries its A2UI surface");
      assert.equal(mainReport?.report?.seq, ticketView?.latestReport?.seq, "the entry names the same accepted Report the Ticket view does");
      assert.equal(mainReport?.report?.receivedAt, ticketView?.latestReport?.receivedAt, "both name when the core accepted the Report, not when Main placed or the period sealed it");
      assert.ok(executor.items.some((entry) => entry.kind === "trigger" && entry.text.includes("write hello.txt")), "the brief is the Executor's first input");
      assert.ok(executor.items.some((entry) => entry.kind === "tool_result" && entry.tool === "report" && entry.callId === report.callId));
    });
  });
});

test("entries rejects bad input and an unknown Ticket", OPTIONS, async () => {
  await withPivot({ main: scripted(() => say("ok")), messengerless: true, builtin: { workRoot: "unused", agentHome: "unused" } }, async ({ core }) => {
    const code = (error: unknown): string | undefined => (error instanceof CoreError ? error.code : undefined);
    await assert.rejects(core.entries({ conversation: { ticketId: "nope" } }), (error) => code(error) === "unknown_ticket");
    await assert.rejects(core.entries({ conversation: "main", limit: 0 }), (error) => code(error) === "invalid_input");
    await assert.rejects(core.entries({ conversation: "main", limit: 201 }), (error) => code(error) === "invalid_input");
    await assert.rejects(core.entries({ conversation: "main", before: "abc" }), (error) => code(error) === "invalid_input");
    await assert.rejects(core.entries({ conversation: "other" as never }), (error) => code(error) === "invalid_input");
    await assert.rejects(core.watchEntries({ conversation: { ticketId: "nope" } }, () => {}), (error) => code(error) === "unknown_ticket");
    await assert.rejects(core.watchEntries({ conversation: "main", after: "x" }, () => {}), (error) => code(error) === "invalid_input");
  });
});

test("reading entries and watching make no write commit", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const { storage, commits } = countingStorage(new MemoryStorage());
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot({ main: mainThatAnswersInText(), exec: builtinExec(), builtin, env: workDirEnv, telemetry, messengerless: true, storage }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();

      const before = commits.length;
      await core.entries({ conversation: "main" });
      await core.entries({ conversation: { ticketId } });
      const lines: ConversationEntry[] = [];
      const watch = await core.watchEntries({ conversation: "main", after: "0" }, (batch) => void lines.push(...batch));
      assert.ok(lines.length > 0, "the replay delivered the existing entries");
      await watch.stop();
      await watch.closed;
      assert.equal(commits.length, before, "no commit reached the storage");
    });
  });
});

test("watchEntries replays after an entry, then delivers new entries in order, and stops on request", OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  await withPivot({ main, messengerless: true, builtin: { workRoot: "unused", agentHome: "unused" } }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("w0", "first"));
    await probe.mainIdle();
    const existing = (await core.entries({ conversation: "main", limit: 200 })).items;
    const oldest = existing.at(-1)!;
    assert.ok(existing.length >= 2);

    const replayed: ConversationEntry[] = [];
    const replayWatch = await core.watchEntries({ conversation: "main", after: oldest.id }, (batch) => void replayed.push(...batch));
    assert.deepEqual(
      replayed.map((entry) => entry.id),
      existing.filter((entry) => rawId(entry) > rawId(oldest)).reverse().map((entry) => entry.id),
      "the entries after `after` arrive first, oldest first",
    );
    await replayWatch.stop();

    const seen: ConversationEntry[] = [];
    const answered = deferred();
    const watch = await core.watchEntries({ conversation: "main" }, (batch) => {
      seen.push(...batch);
      if (batch.some((entry) => entry.kind === "assistant")) answered.resolve();
    });
    assert.equal(seen.length, 0, "without `after` nothing old is replayed");
    await core.receive(consoleTrigger("w1", "second"));
    await withTimeout(answered.promise, "Main's answer to reach the watch");
    assert.deepEqual(
      seen.map((entry) => entry.kind),
      ["trigger", "assistant"],
    );
    assert.ok(seen[0]!.text.includes("second"));
    assert.equal(seen[1]!.text, "ok");
    assert.ok(rawId(seen[0]!) < rawId(seen[1]!), "oldest first");

    await watch.stop();
    await watch.closed;
    await watch.stop();
    const count = seen.length;
    await core.receive(consoleTrigger("w2", "third"));
    await probe.mainIdle();
    assert.equal(seen.length, count, "a stopped watch delivers nothing");
  });
});

test("watchEntries sends the answer being written and clears it when the entry commits", OPTIONS, async () => {
  // The faux streamer splits a text block into random 3-5 token chunks, at most 20 characters. An answer that fits
  // in one chunk is added and committed in the same turn, so no watch value can ever carry it and this test would
  // wait for a partial that never exists. Keep the answer longer than one chunk so a chunk has to wait for the next.
  const answer = "a streamed answer that arrives in pieces and leaves the watch a gap";
  const main = scripted(() => say(answer));
  await withPivot({ main, messengerless: true, mainTokensPerSecond: 4, builtin: { workRoot: "unused", agentHome: "unused" } }, async ({ core, probe }) => {
    const partials: (PartialAnswer | undefined)[] = [];
    const firstText = deferred();
    const cleared = deferred();
    let seen = false;
    const activity: (string | undefined)[] = [];
    const watch = await core.watchEntries({ conversation: "main" }, () => {}, (partial) => {
      partials.push(partial);
      if (partial?.blocks.some((block) => block.kind === "text" && block.text.length > 0)) {
        assert.ok(activity.includes("model"), "busy arrives before the first text");
        seen = true;
        firstText.resolve();
      } else if (seen && partial === undefined) cleared.resolve();
    }, undefined, (value) => activity.push(value?.kind));
    await core.receive(consoleTrigger("stream-1", "go"));
    await withTimeout(firstText.promise, "the first partial text");
    await probe.mainIdle();
    await withTimeout(cleared.promise, "the partial answer to clear");
    const shown = partials.filter((partial): partial is PartialAnswer => partial !== undefined);
    const text = shown.at(-1)?.blocks.find((block) => block.kind === "text")?.text ?? "";
    assert.ok(text.length > 0 && answer.startsWith(text), `a prefix of the answer arrived first: ${JSON.stringify(text)}`);
    assert.equal(partials.at(-1), undefined, "the committed entry replaced the provisional answer");
    assert.equal(activity[0], undefined, "a new follow receives the idle snapshot");
    assert.equal(activity.at(-1), undefined, "the run ending clears busy independently of the partial clear");
    await watch.stop();
  });
});

test("watchEntries sends the answer being written as block events and ends the generation with its entry", OPTIONS, async () => {
  const answer = "a streamed answer that arrives in pieces and leaves the watch a gap";
  const main = scripted(() => say(answer));
  await withPivot({ main, messengerless: true, mainTokensPerSecond: 4, builtin: { workRoot: "unused", agentHome: "unused" } }, async ({ core, probe }) => {
    const events: BlockEvent[] = [];
    const firstText = deferred();
    const ended = deferred();
    const watch = await core.watchEntries({ conversation: "main" }, () => {}, undefined, (batch) => {
      events.push(...batch);
      if (batch.some((event) => event.type === "block.delta" && event.text.length > 0)) firstText.resolve();
      if (batch.some((event) => event.type === "generation.end")) ended.resolve();
    });
    await core.receive(consoleTrigger("stream-blocks-1", "go"));
    await withTimeout(firstText.promise, "the first block delta");
    await probe.mainIdle();
    await withTimeout(ended.promise, "the generation's end");
    assert.ok(events.some((event) => event.type === "block.open" && event.kind === "text"), "a text block opens");
    const text = events.flatMap((event) => (event.type === "block.delta" ? [event.text] : [])).join("");
    assert.ok(answer.startsWith(text) && text.length > 0, `the deltas are a prefix of the answer: ${JSON.stringify(text)}`);
    const ends = events.filter((event) => event.type === "generation.end");
    assert.equal(ends.length, 1);
    assert.equal(ends[0]?.entryIds.length, 1, "the committed assistant entry replaces the provisional block");
    await watch.stop();
  });
});

test("an assistant turn renders its thinking, and a tool call pairs with its result by call id", OPTIONS, async () => {
  const huge = "b".repeat(6000);
  const main = scripted((_last, index) => {
    if (index === 0) return fauxAssistantMessage([fauxThinking("weighing the options"), fauxText("on it"), fauxToolCall("create_ticket", { brief: huge })], { stopReason: "toolUse" });
    return fauxAssistantMessage([{ ...fauxThinking(""), redacted: true }, fauxText("done")]);
  });
  await withPivot({ main, messengerless: true, builtin: { workRoot: "unused", agentHome: "unused" } }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("t1", "hello"));
    await probe.mainIdle();
    const items = (await core.entries({ conversation: "main", limit: 200 })).items;

    const thinking = items.filter((entry) => entry.kind === "thinking");
    assert.deepEqual(thinking.map((entry) => entry.text), ["(redacted)", "weighing the options"], "newest first: a redacted part says so instead of showing nothing");
    const answer = items.find((entry) => entry.kind === "assistant" && entry.text === "on it")!;
    const first = thinking.at(-1)!;
    assert.equal(first.id.split(".")[0], answer.id.split(".")[0], "the parts of one turn share its entry id");
    assert.notEqual(first.id, answer.id);

    const toolCall = items.find((entry) => entry.kind === "tool_call")!;
    const result = items.find((entry) => entry.kind === "tool_result")!;
    assert.ok(toolCall.callId !== undefined && toolCall.callId.length > 0, "a call carries the model's call id");
    assert.equal(result.callId, toolCall.callId, "its result carries the same id");
    assert.equal(result.isError, true, "a create_ticket with a 6000-character brief fails, and the failure shows");
    assert.ok(toolCall.args!.length > 6000 && !toolCall.args!.endsWith("..."), "a 6000-character brief's args come back whole");
    assert.equal(items.find((entry) => entry.kind === "assistant" && entry.text === "done")!.isError, undefined, "isError is absent unless the tool failed");
  });
});

test("a watch ends when Pivot closes", OPTIONS, async () => {
  let closed: Promise<void> | undefined;
  await withPivot({ main: scripted(() => say("ok")), messengerless: true, builtin: { workRoot: "unused", agentHome: "unused" } }, async ({ core }) => {
    closed = (await core.watchEntries({ conversation: "main" }, () => {})).closed;
  });
  await withTimeout(closed!, "the watch to end with Pivot");
});

test("an assistant entry names the model, the thinking level and the tokens it used; a thinking part names its model", OPTIONS, async () => {
  const RESULT = "hello.txt written";
  const main = scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    const content = trigger
      ? { content: [fauxThinking("weighing it"), fauxToolCall("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" })], options: { stopReason: "toolUse" as const } }
      : { content: [fauxText(`The result: ${RESULT}`)], options: {} };
    return fauxAssistantMessage(content.content, content.options);
  });
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const exec = scripted(() => fauxAssistantMessage([fauxText("reporting now"), fauxToolCall("report", { state: "ready", text: RESULT })], { stopReason: "toolUse" }));
    await withPivot({ main, exec, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, env: workDirEnv, telemetry, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "please write hello.txt"));
      await telemetry.waitEnded("pivot.ticket");
      await probe.mainIdle();

      const items = (await core.entries({ conversation: "main", limit: 200 })).items;
      const answer = items.find((entry) => entry.kind === "assistant" && entry.text === `The result: ${RESULT}`)!;
      assert.equal(answer.model, "faux-main/main-1");
      assert.equal(answer.thinkingLevel, "medium");
      const usage = answer.usage!;
      assert.deepEqual(Object.keys(usage).sort(), ["cacheRead", "cacheWrite", "cost", "input", "output", "totalTokens"]);
      assert.equal(usage.totalTokens, usage.input + usage.output + usage.cacheRead + usage.cacheWrite, "the turn's own token counts");
      assert.ok(Number.isFinite(usage.cost) && usage.cost >= 0, "and what they cost");
      const thinking = items.find((entry) => entry.kind === "thinking" && entry.text === "weighing it")!;
      assert.equal(thinking.model, "faux-main/main-1", "a thinking block names the model that produced it");
      assert.equal(thinking.usage, undefined, "only the model, no tokens of its own");
      assert.equal(items.find((entry) => entry.kind === "tool_call" && entry.tool === "create_ticket")!.usage, undefined, "a tool call carries no usage either");

      const executor = await core.entries({ conversation: { ticketId }, limit: 200 });
      const said = executor.items.find((entry) => entry.kind === "assistant" && entry.text === "reporting now")!;
      assert.equal(said.model, "faux-exec/exec-1", "the Executor's own conversation names its model");
      assert.equal(said.thinkingLevel, "medium");
      assert.equal(typeof said.usage?.totalTokens, "number", "and reports its own tokens");
    });
  });
});
