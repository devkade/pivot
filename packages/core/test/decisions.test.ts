// #693: Main's pending decisions and scoped approvals are durable records on top of Main's questions (#306). A pending
// request keeps its source, scope, resulting action and state through `/clear` and compaction; answering a linked question
// moves it to answered, never to approved; an explicit approval comes only from an unambiguous person's message with a
// verbatim quote, is checked against its exact scope before use, and is marked used or revoked. Every scenario drives the
// real core and the real Main tools from a scripted Main model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execForQuestions, withAttention, type MainQ } from "./attention-kit.ts";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { call, consoleTrigger, deferred, parseTrigger, say, scripted, SOURCE, startPivot, withTimeout, type Last } from "./kit.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";
import { settledRequest } from "./compaction-kit.ts";

const context = {
  version: "question/1", goal: "Choose the next release step", progress: "The candidate is ready for review",
  issue: "Publishing changes the shared branch", evidence: "The release log lists two destinations", recommendation: "Check the review before publishing",
} as const;

const MERGE_SCOPE = { kind: "merge", target: "PR #742", into: "dev" };
const RESTART_SCOPE = { kind: "restart", target: "host" };

// A Main that drives the real ask, decide and read_decisions tools from the phrase the test puts in each message.
// Tool results are routed by their own text, so every branch is chosen by the test's words rather than the card's lines.
function mainForDecisions(grant?: string[], hold?: () => Promise<void>) {
  const inner = scripted(async (last: Last) => {
    if (last.text.endsWith("hold this turn")) await hold?.();
    if (last.role === "toolResult") {
      if (last.text.startsWith("asked 2 questions")) return call("decide", { request: { scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev", questionId: "m1", ...(grant && { grant }) } });
      if (last.text.startsWith("recorded pending decision d1")) return call("decide", { request: { scope: RESTART_SCOPE, resultingAction: "restart the host", questionId: "m2" } });
      return say("done");
    }
    if (!last.text.startsWith("[trigger ") || last.role !== "user") return say("ok");
    const trigger = parseTrigger(last.text);
    const said = last.text.split("\n").at(-1) ?? "";
    if (trigger === undefined) return say("ok");
    if (grant && said.includes("ask merge and restart")) return call("ask", { context, questions: [
      { text: "Merge PR #742 into dev?", options: [{ key: "merge", label: "병합", result: "Merge PR #742 into dev", recommended: true, pros: "Earlier feedback", cons: "More review work" }, { key: "wait", label: "대기", result: "Wait", pros: "More time to review", cons: "Publishing delayed" }] },
      { text: "Restart the host?" },
    ] });
    if (said.includes("ask merge and restart")) return call("ask", { context, questions: [{ text: "Approve merge of PR #742 into dev?" }, { text: "Restart the host?" }] });
    if (said === "try withdrawn") return call("decide", { approve: { scope: MERGE_SCOPE, resultingAction: "merge", triggerRef: "console:back", quote: "merge now" } });
    if (said === "manual bypass") return call("decide", { approve: { scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev", triggerRef: trigger.ref, quote: said } });
    if (said === "withdraw first") return call("ask", { withdraw: ["m1"] });
    if (said === "close first") return call("ask", { answered: ["m1"] });
    if (said === "revoke first") return call("decide", { revoke: { id: "a1", reason: "stop" } });
    if (said.includes("do both, whichever")) {
      return call("decide", { approve: { scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev", triggerRef: trigger.ref, quote: "do both", questionId: "m1", decisionId: "d1" } });
    }
    if (said.includes("what is the status?")) {
      return call("decide", { approve: { scope: RESTART_SCOPE, resultingAction: "restart the host", triggerRef: trigger.ref, quote: "what is the status?", questionId: "m2", decisionId: "d2" } });
    }
    if (said.includes("yes, merge it")) {
      return call("decide", { approve: { scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev", triggerRef: trigger.ref, quote: "yes, merge it", questionId: "m1", decisionId: "d1" } });
    }
    if (said.includes("no, do not restart")) {
      return call("decide", { deny: { decisionId: "d2", triggerRef: trigger.ref, quote: "no, do not restart" } });
    }
    if (said.includes("approved continuous merges for plan #693")) {
      return call("decide", { approve: { scope: { kind: "merge", target: "*", into: "dev" }, resultingAction: "merge ready plan #693 rows into dev", triggerRef: trigger.ref, quote: "approved continuous merges for plan #693 into dev", standing: true } });
    }
    if (said.includes("try merge other pr")) return call("decide", { use: { id: "a1", scope: { kind: "merge", target: "PR #738", into: "dev" }, resultingAction: "merge PR #738 into dev" } });
    if (said.includes("try back merge")) return call("decide", { use: { id: "a1", scope: { kind: "back-merge", target: "dev", into: "pivot/x" }, resultingAction: "back-merge dev into pivot/x" } });
    if (said.includes("use a1 again")) return call("decide", { use: { id: "a1", scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev" } });
    if (said.includes("use a1")) return call("decide", { use: { id: "a1", scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev" } });
    if (said.includes("use a2 for pr 738")) return call("decide", { use: { id: "a2", scope: { kind: "merge", target: "PR #738", into: "dev" }, resultingAction: "merge PR #738 into dev" } });
    if (said.includes("use a2 into main")) return call("decide", { use: { id: "a2", scope: { kind: "merge", target: "PR #742", into: "main" }, resultingAction: "merge PR #742 into main" } });
    if (said.includes("revoke a2")) return call("decide", { revoke: { id: "a2", reason: "scope ended" } });
    if (said.includes("use a2 after revoke")) return call("decide", { use: { id: "a2", scope: { kind: "merge", target: "PR #738", into: "dev" }, resultingAction: "merge PR #738 into dev" } });
    if (said.includes("list all decisions")) return call("read_decisions", { all: true });
    if (said.includes("list decisions")) return call("read_decisions", {});
    return say("ok");
  });
  const main: MainQ = { ...inner, deliverResults: [], relays: () => [], whenRelays: () => Promise.resolve() };
  return main;
}

const results = (main: MainQ): string[] => main.calls.filter((last) => last.role === "toolResult").map((last) => last.text);
const lastResultStarting = (main: MainQ, prefix: string): string => results(main).findLast((text) => text.startsWith(prefix)) ?? "";
const cardOf = (main: MainQ): string => main.conversations.at(-1)?.findLast((message) => message.role === "user" && message.text.startsWith("[trigger "))?.text ?? "";
const post = async (pivot: Parameters<Parameters<typeof withAttention>[1]>[0]["pivot"], text: string) => {
  await pivot.messenger.emit({ text });
  await pivot.probe.mainIdle();
};

test("#780: with two questions open, a bound grant records one scoped approval from the original reply", TEST_OPTIONS, async () => {
  const main = mainForDecisions(["merge"]);
  await withAttention({ main, exec: execForQuestions(() => say("working")) }, async ({ pivot }) => {
    await post(pivot, "ask merge and restart");
    const { receipt } = await pivot.core.reply({ threadKey: pivot.messenger.channel, questionRef: "main:ask:2", idempotencyKey: "relay:main:ask:2" });
    assert.equal(receipt.status, "sent");
    assert.match(pivot.messenger.sent[0]?.text ?? "", /1. 병합/);
    await post(pivot, "병합");
    assert.deepEqual((await pivot.core.read({ kind: "decisions" })).decisions.map(item => item.state), ["pending", "pending"]);
    const reply = { ...consoleTrigger("grant", "1", pivot.messenger.channel), source: SOURCE, cardReply: { scope: "main" as const, pv: 2 } };
    await Promise.all([pivot.core.receive(reply), pivot.core.receive(reply), pivot.core.receive({ ...reply, triggerId: "other" })]);
    await pivot.probe.mainIdle();
    const ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map(item => item.state), ["approved", "pending"]);
    assert.deepEqual(ledger.approvals.map(item => [item.questionId, item.decisionId, item.quote, item.scope, item.state]), [["m1", "d1", "1", MERGE_SCOPE, "active"]]);
    assert.equal(ledger.decisions[0]?.answeredBy, "fake-messenger:grant");
    assert.deepEqual(ledger.approvals[0]?.source, { kind: "message", triggerRef: "fake-messenger:grant", threadKey: pivot.messenger.channel });
    const history = (await pivot.core.entries({ conversation: "main", limit: 100 })).items.flatMap(entry => entry.decision?.questionId === "m1" ? [entry.decision.state] : []).reverse();
    assert.deepEqual(history, ["pending", "answered", "approved", "active"]);
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map(item => item.id), ["m2"]);
    await post(pivot, "try merge other pr");
    assert.match(lastResultStarting(main, "not approved:"), /does not cover/);
    await post(pivot, "use a1");
    assert.equal((await pivot.core.read({ kind: "decisions" })).approvals[0]?.state, "used");
  });
});

for (const grant of [["unknown"], ["merge", "merge"]]) {
  test(`grant must identify distinct real choices: ${grant.join(",")}`, TEST_OPTIONS, async () => {
    const main = mainForDecisions(grant);
    await withAttention({ main }, async ({ pivot }) => {
      await post(pivot, "ask merge and restart");
      assert.match(lastResultStarting(main, "invalid_input: decide:"), /grant/);
      assert.deepEqual((await pivot.core.read({ kind: "decisions" })).decisions, []);
    });
  });
}

for (const text of ["2", "1 2", "1 1", "m1: yes, merge it", "close first", "withdraw first", "선택: 병합"]) {
  test(`a grant-bound question never approves from ${text}`, TEST_OPTIONS, async () => {
    const main = mainForDecisions(["merge"]);
    await withAttention({ main }, async ({ pivot }) => {
      const trigger = consoleTrigger("response", text, pivot.messenger.channel);
      await post(pivot, "ask merge and restart");
      if (text.startsWith("선택")) await pivot.core.receive(trigger, { mainQuestionId: "m1" });
      else if (/^\d/.test(text)) await pivot.core.receive({ ...trigger, source: SOURCE, cardReply: { scope: "main", pv: 2 } });
      else await post(pivot, text);
      await pivot.probe.mainIdle();
      if (text.startsWith("m1:")) {
        assert.match(lastResultStarting(main, "invalid_input: decide:"), /cannot be approved manually|ambiguous/);
        assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map(item => item.id), ["m1", "m2"]);
        await post(pivot, "close first");
      }
      await pivot.core.receive({ ...trigger, triggerId: "late", text: "1", source: SOURCE, cardReply: { scope: "main", pv: 2 } });
      await pivot.probe.mainIdle();
      const ledger = await pivot.core.read({ kind: "decisions" });
      assert.deepEqual(ledger.approvals, []);
      assert.deepEqual(ledger.decisions.map(item => item.state), [text === "withdraw first" ? "withdrawn" : "answered", "pending"]);
    });
  });
}

test("stale, unbound, scheduled and mismatched selections leave the grant pending and preserve an unrelated denial", TEST_OPTIONS, async () => {
  const main = mainForDecisions(["merge"]);
  await withAttention({ main }, async ({ pivot }) => {
    await post(pivot, "ask merge and restart");
    const card = { ...consoleTrigger("scheduled", "1", pivot.messenger.channel), source: SOURCE, cardReply: { scope: "main" as const, pv: 2 } };
    await pivot.core.receive({ ...card, raw: { scheduleId: "timer" } });
    await pivot.core.receive({ ...card, triggerId: "old", cardReply: { scope: "main", pv: 1 } });
    await post(pivot, "1");
    await pivot.core.receive(consoleTrigger("other", "no, do not restart"), { mainQuestionId: "m2" });
    await pivot.probe.mainIdle();
    await post(pivot, "manual bypass");
    assert.match(lastResultStarting(main, "invalid_input: decide:"), /cannot be approved manually/);
    await assert.rejects(pivot.core.receive(consoleTrigger("bad", "선택: 대기"), { mainQuestionId: "m1", mainOptionKey: "merge" }), /does not match/);
    await pivot.probe.mainIdle();
    assert.deepEqual((await pivot.core.read({ kind: "decisions" })).decisions.map(item => item.state), ["pending", "denied"]);
    assert.deepEqual((await pivot.core.read({ kind: "decisions" })).approvals, []);
  });
});

test("queued Console selection can be taken back, then retried once across restart and revoked", TEST_OPTIONS, async () => {
  const busy = deferred();
  const release = deferred();
  const main = mainForDecisions(["merge"], () => { busy.resolve(); return release.promise; });
  const storage = new MemoryStorage();
  const open = () => startPivot({ main, exec: execForQuestions(), executor: profileExecutor({ submit: true }).extension, storage: shield(storage) });
  const first = await open();
  await post(first, "ask merge and restart");
  const options = { mainQuestionId: "m1", mainOptionKey: "merge", inputMode: "queue" as const };
  const reply = consoleTrigger("queued", "선택: 병합");
  try {
    await first.core.receive(consoleTrigger("hold", "hold this turn"));
    await withTimeout(busy.promise, "busy Main");
    await first.core.receive(reply, options);
    const ordinary = consoleTrigger("ordinary", "not yet");
    await first.core.receive(ordinary, { mainQuestionId: "m2", inputMode: "queue" });
    assert.equal((await first.core.withdraw({ ...ordinary, conversation: "main" })).result, "withdrawn");
    assert.deepEqual((await first.core.read({ kind: "decisions" })).approvals, []);
    assert.equal((await first.core.withdraw({ conversation: "main", source: reply.source, triggerId: reply.triggerId })).result, "withdrawn");
  } finally {
    release.resolve();
  }
  await first.probe.mainIdle();
  await first.stop();
  const second = await open();
  await second.core.receive(reply, options);
  assert.deepEqual((await second.core.read({ kind: "waiting" })).map(item => item.id), ["m1", "m2"]);
  assert.deepEqual((await second.core.read({ kind: "decisions" })).decisions.map(item => item.state), ["pending", "pending"]);
  const fresh = { ...reply, triggerId: "fresh" };
  await second.core.receive(fresh, options);
  await second.probe.mainIdle();
  await second.stop();
  const third = await open();
  await third.core.receive(fresh, options);
  assert.equal((await third.core.withdraw({ ...fresh, conversation: "main" })).result, "settled");
  assert.deepEqual((await third.core.read({ kind: "waiting" })).map(item => item.id), ["m2"]);
  assert.deepEqual((await third.core.read({ kind: "decisions" })).approvals.map(item => [item.quote, item.state]), [[reply.text, "active"]]);
  await third.core.receive(consoleTrigger("revoke", "revoke first"));
  await third.probe.mainIdle();
  await third.core.receive(consoleTrigger("use", "use a1"));
  await third.probe.mainIdle();
  assert.match(lastResultStarting(main, "not approved:"), /revoked/);
  await third.stop();
});

test("taking back a queued Main answer restores only its question and pending decision", TEST_OPTIONS, async () => {
  const started = deferred();
  const gate = deferred();
  const main = mainForDecisions(undefined, () => { started.resolve(); return gate.promise; });
  await withAttention({ main, exec: execForQuestions(() => say("working")) }, async ({ pivot }) => {
    await post(pivot, "ask merge and restart");
    const before = await pivot.core.read({ kind: "waiting" });
    await pivot.messenger.emit({ text: "hold this turn" });
    await withTimeout(started.promise, "busy Main");
    try {
      const answer = consoleTrigger("back", "merge now");
      await pivot.core.receive(answer, { mainQuestionId: "m1", inputMode: "queue" });
      await pivot.core.receive(consoleTrigger("kept", "wait"), { mainQuestionId: "m2", inputMode: "queue" });
      for (let i = 0; i < 2; i++) assert.equal((await pivot.core.withdraw({ ...answer, conversation: "main" })).result, "withdrawn");
    } finally { gate.resolve(); }
    await pivot.probe.mainIdle();
    assert.equal((await pivot.core.withdraw({ ...consoleTrigger("kept", "wait"), conversation: "main" })).result, "settled");
    assert.deepEqual(await pivot.core.read({ kind: "waiting" }), before.slice(0, 1));
    const ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map(item => item.state), ["pending", "answered"]);
    const entries = (await pivot.core.entries({ conversation: "main", limit: 100 })).items;
    assert.deepEqual(entries.filter(e => e.question?.id === "m1").map(e => e.question?.event), ["asked"]);
    assert.ok(!main.calls.some(last => last.role === "user" && last.text.includes("merge now")));
    await post(pivot, "try withdrawn");
    assert.match(lastResultStarting(main, "invalid_input: decide:"), /withdrawn/);
    assert.deepEqual((await pivot.core.read({ kind: "decisions" })).approvals, []);
  });
});

test("a numbered answer changes only its pending decision and a stale or unbound number cannot authorize work", TEST_OPTIONS, async () => {
  const main = mainForDecisions();
  await withAttention({ main, exec: execForQuestions(() => say("working")) }, async ({ pivot }) => {
    await post(pivot, "ask merge and restart");
    await pivot.core.receive({ ...consoleTrigger("bound", "1: yes", pivot.messenger.channel), cardReply: { scope: "main", pv: 2 } });
    await pivot.probe.mainIdle();
    await pivot.core.receive({ ...consoleTrigger("old", "2: what is the status?"), cardReply: { scope: "main", pv: 1 } });
    await pivot.probe.mainIdle();
    assert.match(lastResultStarting(main, "invalid_input: decide:"), /ambiguous and cannot be an approval/);
    await post(pivot, "2: what is the status?");
    assert.match(lastResultStarting(main, "invalid_input: decide:"), /ambiguous and cannot be an approval/);
    const ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map(item => item.state), ["answered", "pending"]);
    assert.deepEqual(ledger.approvals, []);
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map(item => item.id), ["m2"]);
  });
});

test("DEC1: pending decisions keep source, scope, state and action through /clear and compaction, ambiguous replies and unrelated messages never approve, and scope boundaries refuse unrelated use", TEST_OPTIONS, async () => {
  const main = mainForDecisions();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec, compaction: { enabled: false, keepRecentTokens: 100 } }, async ({ pivot }) => {
    await post(pivot, "ask merge and restart");
    const asked = await pivot.core.read({ kind: "waiting" });
    assert.deepEqual(asked.map((question) => question.id), ["m1", "m2"]);

    let ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map((item) => [item.id, item.state, item.questionId, item.source.kind, item.resultingAction]), [
      ["d1", "pending", "m1", "question", "merge PR #742 into dev"],
      ["d2", "pending", "m2", "question", "restart the host"],
    ]);
    assert.deepEqual(ledger.decisions[0]?.scope, MERGE_SCOPE, "the scope is stored as given");
    assert.deepEqual(ledger.decisions[1]?.scope, RESTART_SCOPE);
    assert.equal(ledger.approvals.length, 0, "a pending request is distinct from an approval");
    assert.match(lastResultStarting(main, "recorded pending decision d1"), /a pending request is not an approval/);

    // An ambiguous reply (no id while two questions are open) closes nothing and cannot be approved.
    await post(pivot, "do both, whichever you think is better");
    assert.match(cardOf(main), /not bound to a question/);
    assert.match(lastResultStarting(main, "invalid_input: decide:"), /ambiguous and cannot be an approval/);
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map((item) => item.state), ["pending", "pending"], "ambiguous reply changed neither decision");
    assert.equal(ledger.approvals.length, 0, "and created no approval");
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map((question) => question.id), ["m1", "m2"]);

    // A person's message that does not answer the linked question cannot approve it either.
    await post(pivot, "what is the status?");
    assert.match(lastResultStarting(main, "invalid_input: decide:"), /ambiguous and cannot be an approval/);
    assert.equal((await pivot.core.read({ kind: "decisions" })).approvals.length, 0);

    // `/clear` takes away Main's context, not the ledger or its entries.
    assert.equal((await pivot.core.clearMain({ requestId: "clear-1" })).result, "cleared");
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map((item) => [item.id, item.state, item.questionId]), [["d1", "pending", "m1"], ["d2", "pending", "m2"]]);
    assert.deepEqual(ledger.decisions[0]?.scope, MERGE_SCOPE);
    await post(pivot, "list decisions");
    const listed = lastResultStarting(main, "decisions:");
    assert.match(listed, /decisions: 2 pending, 0 active approvals/);
    assert.match(listed, /- d1 pending \(source question m1; scope merge PR #742 into dev; resulting action merge PR #742 into dev;/);
    assert.match(listed, /- d2 pending \(source question m2; scope restart host; resulting action restart the host;/);

    // A compaction keeps the same durable records and the same retrieval.
    const started = await pivot.core.compact({ requestId: "compact-1" });
    assert.equal(started.result, "started");
    assert.equal((await settledRequest(pivot)).state, "compacted");
    await pivot.probe.mainIdle();
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map((item) => [item.id, item.state, item.questionId]), [["d1", "pending", "m1"], ["d2", "pending", "m2"]]);
    await post(pivot, "list decisions");
    assert.match(lastResultStarting(main, "decisions:"), /- d1 pending \(source question m1; scope merge PR #742 into dev/);

    // Answering m1 closes only that question and moves d1 to answered, never to approved.
    await pivot.core.receive(consoleTrigger("approve", "yes, merge it"), { mainQuestionId: "m1" });
    await pivot.probe.mainIdle();
    assert.match(cardOf(main), /This answers your question: m1 \(Approve merge of PR #742 into dev\?\)/);
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map((item) => [item.id, item.state]), [["d1", "approved"], ["d2", "pending"]]);
    assert.equal(ledger.approvals.length, 1, "the explicit approval is a separate record");
    const a1 = ledger.approvals[0]!;
    assert.equal(a1.id, "a1");
    assert.equal(a1.state, "active");
    assert.equal(a1.decisionId, "d1");
    assert.equal(a1.questionId, "m1");
    assert.equal(a1.quote, "yes, merge it");
    assert.equal(a1.source.kind, "message");
    assert.ok(a1.source.kind === "message" && a1.source.triggerRef.includes(":"));
    assert.deepEqual(a1.scope, MERGE_SCOPE);
    assert.equal(a1.resultingAction, "merge PR #742 into dev");
    assert.equal(ledger.decisions[0]?.approvalId, "a1");
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map((question) => question.id), ["m2"], "only m1 closed");

    // With only m2 open, a message that does not answer it still cannot approve it: it is unrelated work, not a reply.
    await post(pivot, "what is the status?");
    assert.match(lastResultStarting(main, "invalid_input: decide:"), /question m2 is still open/);
    assert.equal((await pivot.core.read({ kind: "decisions" })).approvals.length, 1, "still only a1");

    // A used approval cannot cover another PR, a back-merge or any unrelated action.
    await post(pivot, "try merge other pr");
    assert.match(lastResultStarting(main, "not approved:"), /covers merge PR #742 into dev and does not cover merge PR #738 into dev/);
    await post(pivot, "try back merge");
    assert.match(lastResultStarting(main, "not approved:"), /does not cover back-merge dev into pivot\/x/);
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.equal(ledger.approvals[0]?.state, "active", "refusals change nothing");

    // The exact scoped action consumes the one-shot approval, and a repeat is refused.
    await post(pivot, "use a1");
    assert.match(lastResultStarting(main, "approval a1 used for merge PR #742 into dev"), /covers no further action/);
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.equal(ledger.approvals[0]?.state, "used");
    assert.equal(ledger.approvals[0]?.usedFor, "merge PR #742 into dev");
    await post(pivot, "use a1 again");
    assert.match(lastResultStarting(main, "not approved:"), /already used for merge PR #742 into dev/);
    assert.equal((await pivot.core.read({ kind: "decisions" })).approvals[0]?.state, "used");

    // Denying m2 records a denial, not an approval.
    await pivot.core.receive(consoleTrigger("deny", "no, do not restart"), { mainQuestionId: "m2" });
    await pivot.probe.mainIdle();
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map((item) => [item.id, item.state]), [["d1", "approved"], ["d2", "denied"]]);
    assert.equal(ledger.approvals.length, 1);

    // A standing pre-authorized scope covers every target for the approved action/destination, nothing else, and revoking stops it.
    await post(pivot, "Kade approved continuous merges for plan #693 into dev");
    ledger = await pivot.core.read({ kind: "decisions" });
    const a2 = ledger.approvals.find((item) => item.id === "a2");
    assert.ok(a2);
    assert.equal(a2.state, "active");
    assert.equal(a2.standing, true);
    assert.equal(a2.source.kind, "message");
    assert.match(a2.quote, /approved continuous merges for plan #693 into dev/);
    assert.deepEqual(a2.scope, { kind: "merge", target: "*", into: "dev" });

    await post(pivot, "use a2 for pr 738");
    assert.match(lastResultStarting(main, "approval a2 used for merge PR #738 into dev"), /standing scope stays active/);
    await post(pivot, "use a2 into main");
    assert.match(lastResultStarting(main, "not approved:"), /does not cover merge PR #742 into main/);
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.equal(ledger.approvals.find((item) => item.id === "a2")?.state, "active", "a refused destination leaves the standing scope active");
    assert.equal(ledger.approvals.find((item) => item.id === "a2")?.uses?.length, 1);

    await post(pivot, "revoke a2");
    assert.match(lastResultStarting(main, "revoked approval a2"), /covers no action now/);
    await post(pivot, "use a2 after revoke");
    assert.match(lastResultStarting(main, "not approved:"), /was revoked/);
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.equal(ledger.approvals.find((item) => item.id === "a2")?.state, "revoked");
    assert.equal(ledger.approvals.find((item) => item.id === "a2")?.revokeReason, "scope ended");

    // Full retrieval after all transitions, and the Console's display entries carry the same latest states.
    await post(pivot, "list all decisions");
    const all = lastResultStarting(main, "decisions:");
    assert.match(all, /\(full ledger\)/);
    assert.match(all, /- d1 approved/);
    assert.match(all, /- d2 denied/);
    assert.match(all, /- a1 used/);
    assert.match(all, /- a2 revoked/);

    const entries = (await pivot.core.entries({ conversation: "main", limit: 200 })).items;
    const snapshots = entries.filter((entry) => entry.kind === "decision").map((entry) => entry.decision).reverse();
    const latest = new Map<string, string>();
    for (const snapshot of snapshots) if (snapshot !== undefined) latest.set(`${snapshot.record}:${snapshot.id}`, snapshot.state);
    assert.equal(latest.get("pending:d1"), "approved");
    assert.equal(latest.get("pending:d2"), "denied");
    assert.equal(latest.get("approval:a1"), "used");
    assert.equal(latest.get("approval:a2"), "revoked");
    assert.ok(snapshots.some((snapshot) => snapshot?.source.kind === "question" && snapshot.questionId === "m1"));
    assert.ok(snapshots.some((snapshot) => snapshot?.source.kind === "message" && snapshot.quote === "yes, merge it"));
  });
});


function mainForQuestionCloses() {
  const inner = scripted((last: Last) => {
    if (last.role === "toolResult") {
      if (last.text.startsWith("asked 1 question: m1")) return call("decide", { request: { scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev", questionId: "m1" } });
      if (last.text.startsWith("asked 1 question: m2")) return call("decide", { request: { scope: MERGE_SCOPE, resultingAction: "merge PR #742 into dev", questionId: "m2" } });
      return say("done");
    }
    if (!last.text.startsWith("[trigger ") || last.role !== "user") return say("ok");
    const said = last.text.split("\n").at(-1) ?? "";
    if (said.includes("ask for withdraw")) return call("ask", { context, questions: [{ text: "Approve merge of PR #742 into dev?" }] });
    if (said.includes("drop the first question")) return call("ask", { withdraw: ["m1"] });
    if (said.includes("ask for prose")) return call("ask", { context, questions: [{ text: "Approve merge of PR #742 into dev?" }] });
    if (said.includes("answered in prose")) return call("ask", { answered: ["m2"] });
    return say("ok");
  });
  const main: MainQ = { ...inner, deliverResults: [], relays: () => [], whenRelays: () => Promise.resolve() };
  return main;
}

test("DEC2: withdrawing or closing a linked Main question moves its pending decision to withdrawn or answered, never approved", TEST_OPTIONS, async () => {
  const main = mainForQuestionCloses();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await post(pivot, "ask for withdraw");
    await post(pivot, "drop the first question");
    let ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map((item) => [item.id, item.state, item.questionId]), [["d1", "withdrawn", "m1"]]);
    assert.equal(ledger.approvals.length, 0);

    await post(pivot, "ask for prose");
    await post(pivot, "answered in prose");
    ledger = await pivot.core.read({ kind: "decisions" });
    assert.deepEqual(ledger.decisions.map((item) => [item.id, item.state, item.questionId]), [["d1", "withdrawn", "m1"], ["d2", "answered", "m2"]]);
    assert.equal(ledger.approvals.length, 0, "a prose answer closes the question and leaves an explicit approval to decide");

    const entries = (await pivot.core.entries({ conversation: "main", limit: 200 })).items;
    const latest = new Map<string, string>();
    for (const snapshot of entries.filter((entry) => entry.kind === "decision").map((entry) => entry.decision).reverse()) {
      if (snapshot !== undefined) latest.set(`${snapshot.record}:${snapshot.id}`, snapshot.state);
    }
    assert.equal(latest.get("pending:d1"), "withdrawn");
    assert.equal(latest.get("pending:d2"), "answered");
  });
});
