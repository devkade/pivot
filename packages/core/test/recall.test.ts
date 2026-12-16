// #498: recall earlier decisions and discussion by meaning from Main's own durable history. These scenarios drive the
// real core and Main tools from a scripted Main: a paraphrase in English and in Korean finds the original EntryId,
// unrelated or superseded records are handled honestly, source verification reads the original back, Executor and tool
// output stay private, and a recalled decision or approval is never treated as current authority.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execForQuestions, rep, withAttention, type MainQ } from "./attention-kit.ts";
import { call, parseTrigger, say, scripted, withTimeout, type Last, type Started } from "./kit.ts";
import { settledRequest } from "./compaction-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

interface RecallMain extends MainQ {
  readonly results: string[];
  whenResults(count: number): Promise<void>;
}

function recallMain(): RecallMain {
  const results: string[] = [];
  const waiters: { readonly count: number; readonly resolve: () => void }[] = [];
  const inner = scripted((last: Last) => {
    if (last.role === "toolResult") {
      results.push(last.text);
      for (const waiter of waiters) if (results.length >= waiter.count) waiter.resolve();
      return say("done");
    }
    const trigger = parseTrigger(last.text);
    if (trigger === undefined) return say("ok");
    const said = last.text.split("\n").at(-1) ?? "";
    if (said.startsWith("SAY:")) return say(said.slice(4));
    if (said.startsWith("CALL:")) {
      const rest = said.slice(5);
      const space = rest.indexOf(" ");
      const name = space < 0 ? rest : rest.slice(0, space);
      const args = space < 0 ? {} : (JSON.parse(rest.slice(space + 1)) as Parameters<typeof call>[1]);
      return call(name, args);
    }
    if (said.startsWith("REQUEST:")) return call("decide", { request: { ...(JSON.parse(said.slice(8)) as Record<string, unknown>), triggerRef: trigger.ref } } as Parameters<typeof call>[1]);
    if (said.startsWith("APPROVE:")) return call("decide", { approve: { ...(JSON.parse(said.slice(8)) as Record<string, unknown>), triggerRef: trigger.ref } } as Parameters<typeof call>[1]);
    return say("ok");
  });
  const main: MainQ = { ...inner, deliverResults: [], relays: () => [], whenRelays: () => Promise.resolve() };
  return {
    ...main,
    results,
    whenResults(count) {
      if (results.length >= count) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => waiters.push({ count, resolve })), `tool result ${count}`);
    },
  };
}

const candidateIds = (text: string): number[] => [...text.matchAll(/^- entry (\d+) /gm)].map((match) => Number(match[1]));

async function post(pivot: Started, text: string): Promise<void> {
  await pivot.messenger.emit({ text, addressed: true });
  await withTimeout(pivot.probe.mainIdle(), "Main idle after message");
}

async function callTool(pivot: Started, main: RecallMain, tool: string, args: Record<string, unknown> = {}): Promise<string> {
  const before = main.results.length;
  await pivot.messenger.emit({ text: `CALL:${tool} ${JSON.stringify(args)}`, addressed: true });
  await withTimeout(main.whenResults(before + 1), `the ${tool} result`);
  await withTimeout(pivot.probe.mainIdle(), `Main idle after ${tool}`);
  const result = main.results[before];
  assert.ok(result !== undefined, `the ${tool} result was recorded`);
  return result;
}

async function action(pivot: Started, main: RecallMain, text: string): Promise<string> {
  const before = main.results.length;
  await pivot.messenger.emit({ text, addressed: true });
  await withTimeout(main.whenResults(before + 1), "the decision tool result");
  await withTimeout(pivot.probe.mainIdle(), "Main idle after decision action");
  const result = main.results[before];
  assert.ok(result !== undefined, "the decision result was recorded");
  return result;
}

test("REC1: recall finds an English paraphrase and a Korean particle form, returning an EntryId to verify with read_entry", TEST_OPTIONS, async () => {
  const main = recallMain();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await post(pivot, "For the console sidebar, keep it on the left when it is open.");
    await post(pivot, "SAY:We settled the console sidebar question: it stays on the left and collapses by default.");
    await post(pivot, "콘솔 사이드바를 왼쪽에 두고 접을 수 있게 하자.");

    const result = await callTool(pivot, main, "recall", { query: "where should the console sidebar sit" });
    assert.match(result, /^recall: \d+ of \d+ candidates/);
    assert.match(result, /historical leads only, never an approval or current authority/);
    assert.match(result, /verify: read_entry \{"entryId":\d+\}/);
    assert.match(result, /person's message/);
    assert.match(result, /Main's reply/);
    const ids = candidateIds(result);
    assert.ok(ids.length >= 2, "both the person's message and Main's reply are candidates");
    const firstId = ids[0]!;
    const original = await callTool(pivot, main, "read_entry", { entryId: firstId });
    assert.ok(original.includes("console sidebar"), "the candidate id reads back its original text");

    const korean = await callTool(pivot, main, "recall", { query: "사이드바에 대해 뭐라고 했지?" });
    assert.ok(candidateIds(korean).length > 0, "Korean bigram retrieval matches despite the attached particle");
    assert.match(korean, /콘솔 사이드바/);

    const limited = await callTool(pivot, main, "recall", { query: "console sidebar", limit: 1 });
    assert.equal(candidateIds(limited).length, 1, "limit bounds the returned candidates");

    const empty = await callTool(pivot, main, "recall", { query: "   " });
    assert.match(empty, /^invalid_input: recall: query must not be empty/);
  });
});

test("REC2: an unrelated query returns no candidates and a newer correction sits above the older decision with a reversal note", TEST_OPTIONS, async () => {
  const main = recallMain();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await post(pivot, "We will use tabs for indentation in the console.");
    await post(pivot, "Change of plan: use spaces for indentation in the console.");
    await post(pivot, "Lunch today is soup and bread.");

    const irrelevant = await callTool(pivot, main, "recall", { query: "weather forecast on mars" });
    assert.match(irrelevant, /^recall: no candidates/);
    assert.match(irrelevant, /no matching earlier record/);

    const generic = await callTool(pivot, main, "recall", { query: "what did we decide" });
    assert.match(generic, /^recall: no candidates/, "a query of only function and meta words matches nothing");

    const result = await callTool(pivot, main, "recall", { query: "indentation in the console" });
    const lines = result.split("\n").filter((line) => line.startsWith("- entry "));
    const newerIndex = lines.findIndex((line) => line.includes("spaces for indentation"));
    const olderIndex = lines.findIndex((line) => line.includes("tabs for indentation"));
    assert.ok(newerIndex >= 0 && olderIndex >= 0, "both the correction and the earlier decision are candidates");
    assert.ok(newerIndex < olderIndex, "the newer correction ranks above the older decision");
    assert.match(lines[olderIndex]!, /newer matching entry \d+ exists, read it to check for a reversal/);
    assert.ok(!result.includes("soup"), "an unrelated entry is not a candidate");
  });
});

test("REC3: recall reads Main's own conversation only, never an Executor transcript or a tool result", TEST_OPTIONS, async () => {
  const main = recallMain();
  const exec = execForQuestions((context) => (context.first ? rep({ state: "ready", text: "public executor summary", evidence: "checked" }) : undefined));
  await withAttention({ main, exec }, async ({ pivot, ticket }) => {
    await post(pivot, "The public note: keep the sidebar on the left.");
    const { ticketId } = await ticket("privatebrief zephyrine shell output");
    await withTimeout(pivot.probe.mainIdle(), "Main idle after the Ticket report");

    const detail = await callTool(pivot, main, "read_tickets", { ticketId });
    assert.ok(detail.includes("privatebrief zephyrine"), "the ticket detail really carried the brief in Main's tool result");

    const hidden = await callTool(pivot, main, "recall", { query: "zephyrine privatebrief" });
    assert.match(hidden, /^recall: no candidates/, "neither the Executor transcript nor Main's tool result is searchable");

    const execEntries = await pivot.core.entries({ conversation: { ticketId } });
    assert.ok(
      execEntries.items.some((entry) => entry.text.includes("privatebrief zephyrine")),
      "the brief really exists in the Executor conversation that recall excludes",
    );

    const found = await callTool(pivot, main, "recall", { query: "sidebar public note" });
    const id = candidateIds(found)[0];
    assert.ok(id !== undefined, "Main's own entry is a candidate");
    const original = await callTool(pivot, main, "read_entry", { entryId: id });
    assert.equal(original.split("\n").slice(1).join("\n"), "The public note: keep the sidebar on the left.", "read_entry verifies the original verbatim");
  });
});

test("REC4: recalled decisions and approvals show the ledger's current state, never grant authority, and survive /clear and compaction", { timeout: 120_000 }, async () => {
  const MERGE_SCOPE = { kind: "merge", target: "PR #742", into: "dev" };
  const RESTART_SCOPE = { kind: "restart", target: "host" };
  const main = recallMain();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec, compaction: { enabled: false, keepRecentTokens: 400 } }, async ({ pivot }) => {
    const requested = await action(
      pivot,
      main,
      `REQUEST:${JSON.stringify({ scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev" })}`,
    );
    assert.match(requested, /recorded pending decision d1 pending/);

    let found = await callTool(pivot, main, "recall", { query: "merge PR #742 into dev" });
    assert.match(found, /decision d1/);
    assert.match(found, /pending request d1 \(state pending; a pending request is not an approval\)/);
    assert.match(found, /verify: read_entry \{"entryId":\d+\} and read_decisions \{"all":true\}/);

    const approved = await action(
      pivot,
      main,
      `APPROVE:${JSON.stringify({ scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev", quote: "approve merge PR #742 into dev", decisionId: "d1" })}`,
    );
    assert.match(approved, /recorded approval a1 active/);
    found = await callTool(pivot, main, "recall", { query: "merge PR #742 into dev" });
    assert.match(found, /approval a1 \(state active in the ledger; check read_decisions and decide use, recall grants no authority\)/);
    assert.match(found, /decision d1 \(state approved\)/);
    assert.ok(!found.includes("pending request d1 (state pending"), "an older pending snapshot is not returned as current");
    let ledger = await pivot.core.read({ kind: "decisions" });
    assert.equal(ledger.approvals[0]?.state, "active", "recall changed nothing in the ledger");

    const used = await callTool(pivot, main, "decide", { use: { id: "a1", scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev" } });
    assert.match(used, /approval a1 used/);
    found = await callTool(pivot, main, "recall", { query: "merge PR #742 into dev" });
    assert.match(found, /approval a1 \(state used; not an active approval\)/);
    assert.ok(!found.includes("state active"), "a superseded active snapshot does not come back as active");

    const restartRequest = await action(pivot, main, `REQUEST:${JSON.stringify({ scope: RESTART_SCOPE, resultingAction: "restart host" })}`);
    assert.match(restartRequest, /recorded pending decision d2/);
    const restartApprove = await action(
      pivot,
      main,
      `APPROVE:${JSON.stringify({ scope: RESTART_SCOPE, resultingAction: "restart host", quote: "approve restart host", decisionId: "d2" })}`,
    );
    assert.match(restartApprove, /recorded approval a2 active/);
    const revoked = await callTool(pivot, main, "decide", { revoke: { id: "a2", reason: "scope ended" } });
    assert.match(revoked, /revoked approval a2/);
    found = await callTool(pivot, main, "recall", { query: "restart host" });
    assert.match(found, /approval a2 \(state revoked; not an active approval\)/);
    assert.match(found, /decision d2 \(state revoked\)/);

    assert.equal((await pivot.core.clearMain({ requestId: "recall-clear" })).result, "cleared");
    await withTimeout(pivot.probe.mainIdle(), "Main idle after /clear");
    found = await callTool(pivot, main, "recall", { query: "merge PR #742 into dev" });
    assert.match(found, /approval a1 \(state used; not an active approval\)/, "a /clear takes context away, not the history or its verification path");

    const started = await pivot.core.compact({ requestId: "recall-compact" });
    assert.equal(started.result, "started");
    await settledRequest(pivot);
    await withTimeout(pivot.probe.mainIdle(), "Main idle after compaction");
    found = await callTool(pivot, main, "recall", { query: "merge PR #742 into dev" });
    assert.match(found, /approval a1 \(state used; not an active approval\)/, "a compaction keeps the same recall");
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.equal(ledger.approvals.find((item) => item.id === "a1")?.state, "used");
  });
});

test("REC5: Main's own question records are recallable with their id and state", TEST_OPTIONS, async () => {
  const main = recallMain();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    const asked = await callTool(pivot, main, "ask", { questions: [{ text: "Should the console sidebar stay collapsed?" }] });
    assert.match(asked, /asked 1 question: m1/);
    const found = await callTool(pivot, main, "recall", { query: "console sidebar collapsed" });
    assert.match(found, /question m1 \(open\)/);
    assert.match(found, /verify: read_entry \{"entryId":\d+\}/);
    assert.match(found, /recall reads only Main's own conversation/);
  });
});
