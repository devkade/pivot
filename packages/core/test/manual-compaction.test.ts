// A compaction a person asks for (`Core.compact`, `Core.abortCompaction`, `read({ kind: "compaction" })`): Main's goes
// through Durable's manual compaction and its `beforeCompact` snapshot, an Executor's through Durable's summarizer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CoreError, type FailpointName } from "../src/index.ts";
import { KEPT_ON_REQUEST, SUMMARY_MAX_CHARS } from "../src/compaction.ts";
import { ON_REQUEST, parseSummary, settledRequest, until, withCompaction, type CompactionWorld } from "./compaction-kit.ts";
import { mainForFollowUps, newTicket } from "./follow-kit.ts";
import { deferred, lastOf, say, scripted, startPivot, type Scripted } from "./kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

const ALPHA = "alpha blocked job";
const GAMMA = "invoice gamma job";
const KEEP = "keep the  invoice\nrange the person chose";

async function mainWithTickets(world: CompactionWorld) {
  const a = await world.ticket(ALPHA, "blocked");
  const c = await world.ticket(GAMMA, "completed");
  await world.fill(6);
  return { a, c };
}

test("MC1: Main compacts on request: the snapshot keeps the open Tickets and the person's words, with no model call", TEST_OPTIONS, async () => {
  await withCompaction(ON_REQUEST, async (world) => {
    const { a, c } = await mainWithTickets(world);
    const { pivot } = world;
    const before = await pivot.core.read({ kind: "compaction", conversation: "main" });
    assert.ok(before && before.tokens > 0 && before.running.length === 0 && before.last === undefined);
    assert.equal(await pivot.probe.mainCompactions(), 0, "automatic compaction is off");

    const started = await pivot.core.compact({ requestId: "r1", instructions: KEEP });
    assert.equal(started.result, "started");
    assert.ok(started.result === "started" && started.compaction.state === "running" && started.compaction.tokensBefore === before.tokens);

    const done = await settledRequest(pivot);
    assert.equal(done.state, "compacted");
    assert.equal(done.instructions, KEEP.trim());
    assert.ok(done.tokensAfter !== undefined && done.tokensAfter < done.tokensBefore, `${done.tokensAfter} < ${done.tokensBefore}`);
    assert.ok(done.endedAt !== undefined && done.endedAt >= done.startedAt);
    assert.equal(await pivot.probe.mainCompactions(), 1);

    const { summary } = await pivot.probe.mainContext();
    assert.ok(summary !== undefined && summary.length <= SUMMARY_MAX_CHARS);
    const lines = summary.split("\n");
    assert.equal(lines.at(-1), `${KEPT_ON_REQUEST}keep the invoice range the person chose`, "the words end the snapshot, on one line");
    const parsed = parseSummary(lines.slice(0, -1).join("\n"));
    assert.deepEqual(
      parsed.open.map((item) => item.ticketId),
      [a.ticketId],
      "the open Ticket survives the compaction",
    );
    assert.equal(parsed.ended[0]?.ticketId, c.ticketId);
    assert.equal(world.main.summaryRequests.length, 0, "Main's summary made no model call, instructions or not");

    const again = await pivot.core.compact({ requestId: "r1", instructions: "something else" });
    assert.deepEqual(again, { result: "repeat", compaction: done }, "a repeat starts nothing and answers the record");
    assert.equal(await pivot.probe.mainCompactions(), 1);
    const health = (await pivot.core.read({ kind: "health" })).find((entry) => entry.key === "core/main-compaction");
    assert.deepEqual([health?.status, health?.detail], ["ok", "no compaction failure"]);

    await world.post("after the compaction");
    assert.ok(world.main.calls.at(-1)?.text.includes("after the compaction"), "Main keeps answering on the compacted context");
  });
});

test("MC2: a request while a compaction runs is refused as busy; a repeat is not; the board says one runs", TEST_OPTIONS, async () => {
  const gate = deferred();
  const reached = deferred();
  const testHooks = {
    async failpoint(name: FailpointName) {
      if (name !== "compaction.before-summary") return;
      reached.resolve();
      await gate.promise;
    },
  };
  await withCompaction({ ...ON_REQUEST, testHooks }, async (world) => {
    await mainWithTickets(world);
    const { pivot } = world;
    assert.equal((await pivot.core.compact({ requestId: "first" })).result, "started");
    await reached.promise;

    const busy = await pivot.core.compact({ requestId: "second", instructions: "anything" });
    assert.deepEqual(busy, { result: "busy", running: [{ trigger: "manual", blocking: false, attempt: 1 }] });
    assert.equal((await pivot.core.compact({ requestId: "first" })).result, "repeat", "the running request's own repeat");
    const status = await pivot.core.read({ kind: "compaction", conversation: "main" });
    assert.equal(status?.last?.requestId, "first", "the refused request left no record");
    assert.equal(status?.last?.state, "running");
    const health = (await pivot.core.read({ kind: "health" })).find((entry) => entry.key === "core/main-compaction");
    assert.deepEqual([health?.status, health?.detail], ["ok", "manual compaction running (attempt 1)"]);

    gate.resolve();
    assert.equal((await settledRequest(pivot)).state, "compacted");
    await world.fill(4);
    assert.equal((await pivot.core.compact({ requestId: "third" })).result, "started", "once it ended, the next one starts");
    assert.equal((await settledRequest(pivot)).requestId, "third");
    assert.equal(await pivot.probe.mainCompactions(), 2);
  });
});

test("MC3: an invalid request is refused before anything is recorded; a sealed Executor conversation has no model", TEST_OPTIONS, async () => {
  await withCompaction(ON_REQUEST, async (world) => {
    const { pivot } = world;
    await rejectsWith(pivot.core.compact(null as never), "invalid_input");
    await rejectsWith(pivot.core.compact({ requestId: "" }), "invalid_input");
    await rejectsWith(pivot.core.compact({ requestId: "x".repeat(201) }), "invalid_input");
    await rejectsWith(pivot.core.compact({ requestId: "r", instructions: "  " }), "invalid_input");
    await rejectsWith(pivot.core.compact({ requestId: "r", instructions: "k".repeat(2001) }), "invalid_input");
    await rejectsWith(pivot.core.compact({ requestId: "r", conversation: "other" as never }), "invalid_input");
    await rejectsWith(pivot.core.compact({ requestId: "r", conversation: { ticketId: "nope" } }), "unknown_ticket");
    await rejectsWith(pivot.core.abortCompaction({ conversation: { ticketId: "nope" } }), "unknown_ticket");
    const ended = await world.ticket(GAMMA, "completed");
    assert.deepEqual(await pivot.core.compact({ requestId: "r", conversation: { ticketId: ended.ticketId } }), { result: "no_model" });
    assert.equal((await pivot.core.read({ kind: "compaction", conversation: "main" }))?.last, undefined);
    assert.deepEqual(await pivot.core.abortCompaction({}), { aborted: 0, blocking: 0 }, "nothing running: nothing to stop");
  });
});

// About 24k tokens of the Executor's own text, past Durable's default 20k kept verbatim, so its brief can be summarized.
const LONG_ANSWER = "a careful look at the failing build. ".repeat(2600);
const SUMMARY_PROMPT_START = "<conversation>\n";

interface SummarizingExec extends Scripted {
  // The summarizer's prompts, in order: the serialized conversation, Durable's instructions and any focus.
  readonly prompts: string[];
}

// An Executor that answers its brief at length, reports blocked, and then waits. The summarizer's request goes to `summarize`.
function summarizingExec(summarize: (signal: AbortSignal | undefined) => AssistantMessage | Promise<AssistantMessage>): SummarizingExec {
  const prompts: string[] = [];
  const inner = scripted((last) =>
    last.role === "toolResult"
      ? say("waiting for the range")
      : fauxAssistantMessage([fauxText(LONG_ANSWER), fauxToolCall("report", { state: "blocked", text: "cannot go on", question: "which range?" })], { stopReason: "toolUse" }),
  );
  return {
    ...inner,
    prompts,
    factory: async (context, options, ...rest) => {
      const last = lastOf(context.messages);
      if (last.role !== "user" || !last.text.startsWith(SUMMARY_PROMPT_START)) return inner.factory(context, options, ...rest);
      prompts.push(last.text);
      return summarize(options?.signal);
    },
  };
}

async function blockedTicket(exec: SummarizingExec) {
  const executor = profileExecutor({ submit: true });
  const pivot = await startPivot({ main: mainForFollowUps(), exec, executor: executor.extension });
  const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
  await until(() => pivot.core.read({ kind: "ticket", ticketId }), (view) => view?.status === "blocked", "the Ticket to block");
  await exec.whenCalls(2);
  return { pivot, ticketId };
}

test("MC4: an Executor conversation compacts through its summarizer, with the person's instructions as its focus", TEST_OPTIONS, async () => {
  const exec = summarizingExec(() => say("## Goal\nfix the build"));
  const { pivot, ticketId } = await blockedTicket(exec);
  try {
    const conversation = { ticketId };
    const started = await pivot.core.compact({ conversation, requestId: "exec-1", instructions: "keep the failing test names" });
    assert.equal(started.result, "started");
    const done = await settledRequest(pivot, conversation);
    assert.equal(done.state, "compacted");
    assert.deepEqual(done.conversation, conversation);
    // Only the brief was old enough to summarize here, and the estimate after it counts characters, not reported usage.
    assert.equal(typeof done.tokensAfter, "number");
    assert.equal(exec.prompts.length, 1, "one summarizer call");
    assert.ok(exec.prompts[0]?.endsWith("\n\nAdditional focus: keep the failing test names"), "the instructions reached the summarizer");
    assert.equal((await pivot.core.read({ kind: "compaction", conversation: "main" }))?.last, undefined, "Main's record is apart");
  } finally {
    await pivot.stop();
  }
});

test("MC5: abort stops a slow summarizer and answers once it settled; the context stays as it was and the next request runs", TEST_OPTIONS, async () => {
  const asked = deferred();
  let hang = true;
  const exec = summarizingExec(async (signal) => {
    if (!hang) return say("## Goal\nfix the build");
    asked.resolve();
    await new Promise<void>((resolve) => (signal?.aborted ? resolve() : signal?.addEventListener("abort", () => resolve(), { once: true })));
    return say("cut off");
  });
  const { pivot, ticketId } = await blockedTicket(exec);
  try {
    const conversation = { ticketId };
    const before = await pivot.core.read({ kind: "compaction", conversation });
    await pivot.core.compact({ conversation, requestId: "slow" });
    await asked.promise;
    const running = await pivot.core.read({ kind: "compaction", conversation });
    assert.equal(running?.running.length, 1);

    const aborted = await pivot.core.abortCompaction({ conversation });
    assert.equal(aborted.aborted, 1);
    assert.equal(aborted.blocking, 0);
    assert.equal(aborted.last?.state, "aborted", "the answer is the state after the task settled");
    const after = await pivot.core.read({ kind: "compaction", conversation });
    assert.deepEqual(after?.running, []);
    assert.equal(after?.tokens, before?.tokens, "nothing was compacted");
    assert.equal(after?.failure, undefined, "an abort is not a failure");
    assert.deepEqual(await pivot.core.abortCompaction({ conversation }), { aborted: 0, blocking: 0, last: aborted.last }, "a repeat stops nothing");

    hang = false;
    assert.equal((await pivot.core.compact({ conversation, requestId: "fast" })).result, "started", "not busy after the abort");
    assert.equal((await settledRequest(pivot, conversation)).state, "compacted");
  } finally {
    await pivot.stop();
  }
});
