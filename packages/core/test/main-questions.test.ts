// Main answers bind to cards. Records and the shared waiting list survive context resets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execForQuestions, withAttention, type MainQ } from "./attention-kit.ts";
import { questionEntryOf } from "../src/main-questions.ts";
import { call, consoleTrigger, SOURCE, say, scripted, type Last } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const context = {
  version: "question/1", goal: "Choose the next release step", progress: "The candidate is ready for review",
  issue: "Publishing changes the shared branch", evidence: "The release log lists two destinations", recommendation: "Check the review before publishing",
} as const;

const THREE = [
  {
    text: "Which branch should I merge into?",
    options: [
      { key: "dev", label: "dev", result: "Merge into dev", pros: "Earlier feedback", cons: "More review work" },
      { key: "main", label: "main", result: "Wait for the release", pros: "Stable release", cons: "Longer wait", recommended: true },
    ],
  },
  { text: "Should the release note mention the fix?" },
  { text: "Who should review the change?", input: "short" },
] as const;

// A Main that drives the real `ask` and `read_waiting` tools from the trigger card's own words. Every branch is chosen by
// a phrase the test put in the message, so the card's fixed lines can never pick one by accident.
function mainForQuestions() {
  const waitingTexts: string[] = [];
  const inner = scripted((last) => {
    if (last.role === "toolResult") {
      if (last.text.startsWith("waiting on the person")) waitingTexts.push(last.text);
      return say("recorded");
    }
    if (!last.text.startsWith("[trigger ")) return say("ok");
    const said = last.text.split("\n").at(-1) ?? "";
    if (said === "missing tradeoffs") return call("ask", { context, questions: [{ text: "Publish?", options: [
      { key: "now", label: "Now", result: "Ships today", recommended: true }, { key: "later", label: "Later", result: "Postpone release" },
    ] }] });
    if (said === "old ask") return call("ask", { questions: [{ text: "Publish?" }] });
    if (said.includes("ask three")) return call("ask", { context, questions: THREE.map((question) => ({ ...question })) });
    if (said.includes("ask two")) return call("ask", { context, questions: [{ text: "first open question?" }, { text: "second open question?" }] });
    if (said === "close first five") return call("ask", { answered: ["m1", "m2", "m3", "m4", "m5"] });
    if (said === "drop fourth") return call("ask", { withdraw: ["m4"] });
    if (said.includes("drop the first question")) return call("ask", { withdraw: ["m1"] });
    if (said.includes("list waiting")) return call("read_waiting", {});
    return say("ok");
  });
  const main: MainQ = { ...inner, deliverResults: [], relays: () => [], whenRelays: () => Promise.resolve() };
  return { main, waitingTexts };
}

test("only bound answers close Main questions, preserving card slots across withdrawal, retries and competing replies", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  await withAttention({ main, exec: execForQuestions(() => say("working")) }, async ({ pivot }) => {
    const send = async (id: string, text: string, pv: number) => {
      const result = await pivot.core.receive({ ...consoleTrigger(id, text, pivot.messenger.channel), source: SOURCE, addressed: false, cardReply: { scope: "main", pv } });
      await pivot.probe.mainIdle();
      return result;
    };
    const waiting = async () => (await pivot.core.read({ kind: "waiting" })).map(item => item.id);
    await pivot.messenger.emit({ text: "ask three" });
    await pivot.probe.mainIdle();
    await pivot.messenger.emit({ text: "compare m1 and m2" });
    await pivot.probe.mainIdle();
    assert.deepEqual(await waiting(), ["m1", "m2", "m3"]);
    await pivot.core.receive({ ...consoleTrigger("elsewhere", "1"), source: SOURCE, addressed: false, cardReply: { scope: "main", pv: 3 } });
    await send("old", "1", 2);
    await send("mixed", "1 99", 3);
    assert.deepEqual(await waiting(), ["m1", "m2", "m3"]);
    await send("pick", "2: ask m2 later", 3);
    assert.match(cardOf(main), /선택: main \/ 추가 의견: ask m2 later/);
    assert.deepEqual(await waiting(), ["m2", "m3"]);
    assert.equal((await send("pick", "2: ask m2 later", 3)).result, "duplicate");
    await send("closed", "1", 3);
    await Promise.all([send("one", "4: Ada", 3), send("two", "4: Grace", 3)]);
    assert.deepEqual(await waiting(), ["m2"]);
    const target = { mainQuestionId: "m2", inputMode: "queue" as const };
    await pivot.core.receive(consoleTrigger("direct", "m3: keep this comment"), target);
    await pivot.probe.mainIdle();
    assert.deepEqual(await waiting(), []);
    await assert.rejects(pivot.core.receive(consoleTrigger("late", "again"), target), /no open question/);
    await pivot.messenger.emit({ text: "ask two" });
    await pivot.probe.mainIdle();
    await send("stale", "1: nope", 3);
    assert.deepEqual(await waiting(), ["m4", "m5"]);
    await pivot.messenger.emit({ text: "drop fourth" });
    await pivot.probe.mainIdle();
    await send("withdrawn", "1: too late", 5);
    assert.deepEqual(await waiting(), ["m5"]);
    await send("still-open", "2: still here", 5);
    assert.deepEqual(await waiting(), []);
  });
});

test("a Main reference posts only remaining slots on its own thread, once, and rejects a superseded batch", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  await withAttention({ main, exec: execForQuestions(() => say("working")) }, async ({ pivot }) => {
    const ask = async (text: string) => {
      await pivot.messenger.emit({ text });
      await pivot.probe.mainIdle();
      const result = main.calls.findLast(item => item.role === "toolResult" && item.text.startsWith("asked "));
      const ref = /questionRef=(\S+)/.exec(result?.text ?? "")?.[1];
      assert.ok(ref);
      return { threadKey: pivot.messenger.channel, questionRef: ref, idempotencyKey: `relay:${ref}` };
    };
    const first = await ask("ask three");
    await pivot.messenger.emit({ text: "drop the first question" });
    await pivot.probe.mainIdle();
    const { receipt } = await pivot.core.reply(first);
    assert.equal(receipt.status, "sent");
    assert.deepEqual((await pivot.core.reply(first)).receipt, receipt);
    assert.equal(pivot.messenger.sent.length, 1);
    const card = pivot.messenger.sent[0]?.text ?? "";
    assert.match(card, /3\. Should the release note mention the fix\?\n4\. Who should review the change\?/);
    assert.doesNotMatch(card, /pivot-card|Which branch|\bm\d/);
    const old = await ask("ask two");
    await ask("ask two");
    await assert.rejects(pivot.core.reply(old), /stale/);
    assert.equal(pivot.messenger.sent.length, 1);
  });
});

test("waiting keeps a simultaneous ask in numeric order across m9 and m10", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  await withAttention({ main, exec: execForQuestions(() => say("working")) }, async ({ pivot }) => {
    for (const text of ["ask three", "ask two", "close first five", "ask three", "ask two"]) {
      await pivot.messenger.emit({ text });
      await pivot.probe.mainIdle();
    }
    const waiting = await pivot.core.read({ kind: "waiting" });
    assert.deepEqual(waiting.map((question) => question.id), ["m6", "m7", "m8", "m9", "m10"]);
    const inbox = await pivot.core.read({ kind: "inbox" });
    assert.deepEqual(inbox.waiting, waiting);
    const target = { ticketId: "main", questionId: "m9" };
    await pivot.core.inbox({ ...target, kind: "question-seen" });
    await pivot.core.inbox({ ...target, kind: "aside" });
    const later = await pivot.core.read({ kind: "inbox" });
    assert.deepEqual(later.waiting.filter(item => item.seenAt !== undefined && item.aside).map(item => item.id), ["m9"]);
    assert.deepEqual(later.marks, {});
    assert.deepEqual(await pivot.core.read({ kind: "waiting" }), later.waiting);
    const back = await pivot.core.inbox({ ...target, kind: "unaside" });
    assert.equal(back.waiting[3]?.aside, false);
    assert.equal(back.waiting[3]?.seenAt, later.waiting[3]?.seenAt);
  });
});

const cardOf = (main: { readonly conversations: readonly (readonly Last[])[] }): string =>
  main.conversations.at(-1)?.at(-1)?.text ?? "";

// A Main that closes a question the person answered in prose, without the message naming the id.
function scriptingAnswers(): MainQ {
  const inner = scripted((last) => {
    if (last.role === "toolResult") return say("recorded");
    if (!last.text.startsWith("[trigger ")) return say("ok");
    const said = last.text.split("\n").at(-1) ?? "";
    if (said.includes("ask two")) return call("ask", { context, questions: [{ text: "first open question?" }, { text: "second open question?" }] });
    if (said.includes("answered the first one in prose")) return call("ask", { answered: ["m1"] });
    return say("ok");
  });
  return { ...inner, deliverResults: [], relays: () => [], whenRelays: () => Promise.resolve() };
}

test("old inline questions retain their original numbering without a session lookup", () => {
  const entry = { event: "asked", id: "m7", text: "Which?", options: [{ number: 4, key: "dev", label: "dev", result: "Continue", recommended: true }] };
  assert.deepEqual(questionEntryOf(entry), entry);
  assert.equal(questionEntryOf({ event: "asked", ref: "m7" }), undefined);
});

test("contextless ask explains how to retry without opening anything, and old id prose cannot close a record", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  await withAttention({ main }, async ({ pivot }) => {
    await pivot.messenger.emit({ text: "old ask" });
    await pivot.probe.mainIdle();
    assert.ok(main.calls.some(item => item.role === "toolResult" && item.text.includes("question/1")));
    await pivot.messenger.emit({ text: "missing tradeoffs" });
    await pivot.probe.mainIdle();
    assert.ok(main.calls.some(item => item.role === "toolResult" && item.text.includes("ask: questions[0].options[0].pros")));
    assert.deepEqual(await pivot.core.read({ kind: "waiting" }), []);
    await pivot.messenger.emit({ text: "ask two" });
    await pivot.probe.mainIdle();
    await pivot.messenger.emit({ text: "m1: yes" });
    await pivot.probe.mainIdle();
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map(item => item.id), ["m1", "m2"]);
  });
});

test("MQ1: one ask call with three questions opens three records with distinct ids, and answering one on its card closes only that one", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await pivot.messenger.emit({ text: "ask three" });
    await pivot.probe.mainIdle();
    const asked = await pivot.core.read({ kind: "waiting" });
    assert.deepEqual(asked.map((question) => question.id), ["m1", "m2", "m3"], "three records, each with an id of its own");
    assert.ok(asked.every((question) => question.source.kind === "main"));
    assert.equal(asked[0]?.text, THREE[0].text);
    assert.deepEqual(asked[0]?.options?.map((option) => option.key), ["dev", "main"], "the choices and their recommendation are kept");
    assert.equal(asked[0]?.options?.find((option) => option.recommended === true)?.key, "main");
    assert.equal(asked[1]?.kind, "text");
    assert.equal(asked[2]?.id, "m3");
    // The tool result names the ids and says how to put them to the person.
    const result = main.conversations.at(-1)?.findLast((message) => message.role === "toolResult");
    assert.match(result?.text ?? "", /asked 3 questions: m1, m2, m3/);

    assert.doesNotMatch(result!.text, /Which branch|Wait for the release|dev=|main=/);

    await pivot.core.receive(consoleTrigger("dev", "dev please"), { mainQuestionId: "m1" });
    await pivot.probe.mainIdle();
    assert.match(cardOf(main), /This answers your question: m1 \(Which branch should I merge into\?\)/, "Main reads which question the message answered");
    const left = await pivot.core.read({ kind: "waiting" });
    assert.deepEqual(left.map((question) => question.id), ["m2", "m3"], "only m1 closed");

    // The close is in Main's conversation as its own entry, so a page that never saw the record can still fold it. The
    // entries are listed newest first.
    const entries = (await pivot.core.entries({ conversation: "main", limit: 200 })).items;
    const questions = entries.filter((entry) => entry.kind === "question").map((entry) => entry.question).reverse();
    const replay: typeof questions = [];
    const watch = await pivot.core.watchEntries({ conversation: "main", after: "0" }, batch => {
      for (const entry of batch) if (entry.question) replay.push(entry.question);
    });
    await watch.stop();
    assert.deepEqual(replay, questions);
    assert.deepEqual(questions[0]?.context, context);
    assert.equal(questions[0]?.options?.[1]?.number, 2);
    assert.deepEqual(questions.filter((record) => record?.event === "asked").map((record) => record?.id), ["m1", "m2", "m3"]);
    assert.deepEqual(questions.filter((record) => record?.event === "closed").map((record) => [record?.id, record?.by]), [["m1", "answer"]]);
  });
});

test("Main and Ticket present the same card with separate internal references", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot, ticket }) => {
    const { ticketId } = await ticket("work");
    await exec.whenCalls(1);
    await pivot.messenger.emit({ text: "ask three" });
    await pivot.probe.mainIdle();
    const asked = main.calls.find(call => call.role === "toolResult" && call.text.startsWith("asked 3 questions:"));
    assert.ok(asked);
    const questionRef = /questionRef=(\S+)/.exec(asked.text)?.[1];
    assert.ok(questionRef);
    await pivot.core.reply({ questionRef, threadKey: pivot.messenger.channel, idempotencyKey: `relay:${questionRef}` });
    const posted = pivot.messenger.sent.at(-1)!.text;
    assert.ok(posted.includes(context.goal));
    const body = posted.slice(posted.indexOf(THREE[0].text));
    assert.match(body, /2\. main ★ · Wait for the release/);
    assert.doesNotMatch(body, /m\d|q\d|blocking|dev=|main=/);
    await pivot.core.report({ ticketId, state: "progress", text: "Release", interview: { questions: THREE } });
    await pivot.probe.mainIdle();
    const relay = cardOf(main);
    assert.ok(relay.includes(`\n\n${body}\nquestion q1 (non-blocking)`), relay);
    assert.equal(relay.split("Wait for the release").length, 2);
  });
});

test("MQ2: an answer that names no id with two open questions reaches Main marked ambiguous, and closes nothing", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await pivot.messenger.emit({ text: "ask two" });
    await pivot.probe.mainIdle();
    await pivot.messenger.emit({ text: "do both, whichever you think is better" });
    await pivot.probe.mainIdle();
    const card = cardOf(main);
    assert.match(card, /not bound to a question/, "the card says the answer cannot be mapped");
    assert.doesNotMatch(card, /first open question|second open question/);
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map((question) => question.id), ["m1", "m2"], "nothing closed on a guess");
  });
});

test("MQ3: withdraw closes a record, and a repeated id closes nothing twice", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await pivot.messenger.emit({ text: "ask three" });
    await pivot.probe.mainIdle();
    await pivot.messenger.emit({ text: "drop the first question please" });
    await pivot.probe.mainIdle();
    const result = main.conversations.at(-1)?.findLast((message) => message.role === "toolResult");
    assert.match(result?.text ?? "", /withdrew m1/);
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map((question) => question.id), ["m2", "m3"]);
    const entries = (await pivot.core.entries({ conversation: "main", limit: 200 })).items;
    const closed = entries.filter((entry) => entry.question?.event === "closed").map((entry) => [entry.question?.id, entry.question?.by]);
    assert.deepEqual(closed, [["m1", "withdrawn"]]);
  });
});

test("MQ7: an answer named by id after the fact closes as answered, and an id that is not open changes nothing", TEST_OPTIONS, async () => {
  const main = scriptingAnswers();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await pivot.messenger.emit({ text: "ask two" });
    await pivot.probe.mainIdle();
    await pivot.messenger.emit({ text: "they answered the first one in prose" });
    await pivot.probe.mainIdle();
    assert.match(main.conversations.at(-1)?.findLast((message) => message.role === "toolResult")?.text ?? "", /recorded the person's answer to m1/);
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map((question) => question.id), ["m2"]);
    const entries = (await pivot.core.entries({ conversation: "main", limit: 200 })).items;
    assert.deepEqual(entries.filter((entry) => entry.question?.event === "closed").map((entry) => [entry.question?.id, entry.question?.by]), [["m1", "answer"]]);
  });
});

test("MQ4: the open-questions list returns Main's and Tickets' questions together, oldest first", TEST_OPTIONS, async () => {
  const { main, waitingTexts } = mainForQuestions();
  const exec = execForQuestions(() => say("working"));
  const clock = { t: 1_790_000_000_000 };
  const now = () => clock.t;
  await withAttention({ main, exec, now }, async ({ pivot, ticket }) => {
    const { ticketId } = await ticket("work");
    await exec.whenCalls(1);
    // A Ticket's Report asks its own question first...
    clock.t += 1_000;
    await pivot.core.report({ ticketId, state: "blocked", text: "which range should I cover?" });
    // ...Main asks two later...
    clock.t += 1_000;
    await pivot.messenger.emit({ text: "ask two" });
    await pivot.probe.mainIdle();
    // ...and the list puts them in the order they were asked, whoever asked.
    const list = await pivot.core.read({ kind: "waiting" });
    assert.deepEqual(list.map((question) => [question.source.kind, question.text]), [
      ["ticket", "which range should I cover?"],
      ["main", "first open question?"],
      ["main", "second open question?"],
    ]);
    const fromTicket = list[0]!;
    assert.ok(fromTicket.source.kind === "ticket" && fromTicket.source.ticketId === ticketId);
    assert.equal(fromTicket.blocking, true, "a blocked Report's question blocks");
    assert.deepEqual([...list].sort((a, b) => a.askedAt - b.askedAt).map((question) => question.askedAt), list.map((question) => question.askedAt));

    // Main's own read tool returns the same list, with each id, source and age.
    await pivot.messenger.emit({ text: "list waiting please" });
    await pivot.probe.mainIdle();
    const text = waitingTexts.at(-1) ?? "";
    assert.match(text, /^waiting on the person: 3, oldest first;/);
    assert.match(text, /- q\d+ from T-\d+ \(Executor\) \(blocking,/);
    assert.match(text, /- m1 from Main \(non-blocking,/);
  });
});

test("waiting breaks time ties by the original sequence, preserving Interview order and the latest answer surface", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec, now: () => 1_790_000_000_000 }, async ({ pivot, ticket }) => {
    const { ticketId } = await ticket("work");
    await exec.whenCalls(1);
    await pivot.messenger.emit({ text: "ask two" });
    await pivot.probe.mainIdle();
    const interview = { questions: [{ text: "Where?" }, { text: "When?" }] };
    await pivot.core.report({ ticketId, state: "progress", text: "schedule", interview });
    await pivot.core.report({ ticketId, state: "progress", text: "owner", question: "Who?" });
    await pivot.core.report({ ticketId, state: "blocked", text: "schedule again", interview });
    const list = await pivot.core.read({ kind: "waiting" });
    assert.deepEqual(list.map(({ id, reportSeq }) => [id, reportSeq]), [
      ["m1", undefined], ["q1", 3], ["q1.2", 3], ["m2", undefined], ["q2", 2],
    ]);
  });
});

test("MQ5: the records outlive a `/clear` of Main's context", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await pivot.messenger.emit({ text: "ask two" });
    await pivot.probe.mainIdle();
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map((question) => question.id), ["m1", "m2"]);
    assert.equal((await pivot.core.clearMain({ requestId: "clear-1" })).result, "cleared");
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map((question) => question.id), ["m1", "m2"], "the person's context is not the record");
    // The entries are still in Main's conversation, so the Console still folds the same two open records.
    const entries = (await pivot.core.entries({ conversation: "main", limit: 200 })).items;
    assert.equal(entries.filter((entry) => entry.question?.event === "asked").length, 2);
    assert.equal(entries.filter((entry) => entry.question?.event === "closed").length, 0);
    // A message naming an id after the clear still closes it: the matching never reads Main's context.
    await pivot.core.receive(consoleTrigger("second", "the second one"), { mainQuestionId: "m2" });
    await pivot.probe.mainIdle();
    assert.deepEqual((await pivot.core.read({ kind: "waiting" })).map((question) => question.id), ["m1"]);
  });
});

test("MQ6: a bound answer reports only the remaining count", TEST_OPTIONS, async () => {
  const { main } = mainForQuestions();
  const exec = execForQuestions(() => say("working"));
  await withAttention({ main, exec }, async ({ pivot }) => {
    await pivot.messenger.emit({ text: "ask three" });
    await pivot.probe.mainIdle();
    await pivot.core.receive(consoleTrigger("no", "no, keep it out"), { mainQuestionId: "m2" });
    await pivot.probe.mainIdle();
    const card = cardOf(main);
    assert.match(card, /This answers your question: m2 \(Should the release note mention the fix\?\)/);
    assert.match(card, /read_waiting.*: 2/);
    assert.doesNotMatch(card, /Which branch|Who should review/);
  });
});
