// #541: a numbered reply in the real Discord messenger fake reaches the Executor without a Main round trip.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { startPivotHost, type PivotHost, type PivotProbe } from "@pivot/host";
import { createDiscordMessenger, discordSurfaceOf, DISCORD_EXTENSION_NAME } from "@pivot/extension-messenger";
import { CHANNEL_ID, createFakeDiscord } from "./discord-fake.ts";
import { call, fauxModels, observedTelemetry, openedIn, parseTrigger, say, scripted, withTimeout } from "../kit.ts";

const TOKEN = "discord-token-placeholder-e2e";
const context = {
  version: "question/1", goal: "Choose the next release step", progress: "The candidate is ready for review",
  issue: "Publishing changes the shared branch", evidence: "The release log lists two destinations", recommendation: "Check the review before publishing",
} as const;

const OPTIONS = [
  { key: "a", label: "Ship", result: "merges now" },
  { key: "b", label: "Hold", result: "waits for a fix" },
  { key: "c", label: "Cancel", result: "closes the work" },
] as const;

const core = (host: PivotHost) => {
  const running = host.current();
  assert.ok(running, "Pivot is open");
  return running.core;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate: () => boolean | Promise<boolean>, what: string): Promise<void> {
  return withTimeout(
    (async () => {
      for (;;) {
        if (await predicate()) return;
        await sleep(5);
      }
    })(),
    what,
  );
}

for (const scenario of ["live", "first", "later"]) {
const interrupt = scenario !== "live";
test(interrupt ? `Discord catch-up recovers a numbered answer once after interrupted handover (${scenario} reply)` : "a numbered owner reply answers choice 2 in an isolated Discord thread, while invalid and stale replies stay out of Main", { timeout: 60_000 }, async () => {
  const discord = createFakeDiscord();
  let probe: PivotProbe | undefined;
  let destination = "";
  let questionRef = "";
  let retries = 0;
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    if (last.role === "toolResult" && last.text.startsWith("asked 2 questions")) {
      questionRef = /questionRef=(\S+)/.exec(last.text)?.[1] ?? "";
      return call("reply", { questionRef, threadKey: `discord:${CHANNEL_ID}` });
    }
    if (last.role === "toolResult" && questionRef && retries++ < 2) return call("reply", { questionRef, threadKey: destination });
    const opened = openedIn(last);
    if (opened) return call("reply", { threadKey: opened.thread, text: "started" });
    if (last.role === "user") {
      const report = /reportRef=(\S+) threadKey=(\S+)/.exec(last.text);
      if (report) {
        if (last.text.includes("quiet revise")) return say("ok");
        return call("reply", { reportRef: report[1]!, threadKey: report[2]! });
      }
      const trigger = parseTrigger(last.text);
      if (trigger) {
        if (trigger.body.includes("ask here")) {
          destination = trigger.thread;
          return call("ask", { context, questions: [{ text: "Which destination?", options: OPTIONS.map((option, i) => ({ ...option, recommended: i === 0, pros: "Known outcome", cons: "Requires review" })) }, { text: "When?" }] });
        }
        if (trigger.body.includes("write ")) return call("create_ticket", { triggerRef: trigger.ref, brief: trigger.body });
        return call("reply", { threadKey: trigger.thread, text: "noted" });
      }
    }
    return say("ok");
  });
  const executor = createFakeExecutor();
  const { config: models } = fauxModels(main, scripted(() => say("unused")));
  const dir = await mkdtemp(join(tmpdir(), "pivot-card-"));
  const path = join(dir, "state.sqlite");
  let interrupted = false;
  const history = new Map<string, string>();
  const read = discord.getMessagesAfter.bind(discord);
  discord.getMessagesAfter = async (channel, after, limit) => {
    history.set(channel, after);
    return read(channel, after, limit);
  };
  const open = (interrupt: boolean) => {
    const messenger = createDiscordMessenger(
      { entry: DISCORD_EXTENSION_NAME, guildId: "guild-e2e", channelId: CHANNEL_ID, ownerId: "person-1", getToken: async () => TOKEN },
      discord,
    );
    return startPivotHost({
      ...models,
      openStorage: () => openNodeSqliteStorage(path),
      telemetry: observedTelemetry(),
      replyNudge: false,
      extensions: [
        { name: "@pivot/extension-messenger", facet: definePivotExtensionFacet(discordSurfaceOf(messenger), { entryId: messenger.name }) },
        { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
      ],
      executors: { test: { extension: executor.name } },
      defaultExecutor: "test",
      messengers: [DISCORD_EXTENSION_NAME],
      testHooks: {
        failpoint(name) {
          if (interrupt && name === "receive.after-handover-commit") {
            interrupted = true;
            throw new Error("simulated crash before delivery");
          }
        },
        onOpen(p) {
          probe = p;
        },
      },
    });
  };
  let host = await open(interrupt);
  try {
    assert.ok(probe, "the probe is open");
    const ask = await discord.post(CHANNEL_ID, "write first");
    const thread = ask.id;
    await discord.waitUntil(() => discord.botMessages(thread).some((message) => message.content === "started"), "Main's start line");
    const ticketId = (await core(host).read({ kind: "open-tickets" })).find((ticket) => ticket.startThread === `discord:${thread}`)?.ticketId;
    assert.ok(ticketId, "the Ticket exists");
    await until(() => executor.started.some((assignment) => assignment.ticketId === ticketId), "the Executor's start");
    await core(host).report({
      ticketId,
      state: "progress",
      text: "which branch?",
      interview: { questions: [{ text: "Which branch should I publish?", kind: "choice", options: OPTIONS }] },
    });
    await discord.waitUntil(() => discord.botMessages(thread).some((message) => message.content.includes("1. Ship · merges now")), "the numbered card in the thread");
    await withTimeout(probe!.mainIdle(), "the card relay to settle");
    const postedCard = discord.botMessages(thread).find((message) => message.content.includes("1. Ship · merges now"))!;
    assert.doesNotMatch(postedCard.content, /\[\[pivot-card/, "the machine marker never reaches the person");
    assert.match(postedCard.content, /\n2\. Hold · waits for a fix/);

    if (scenario !== "first") {
      const beforeInvalid = main.calls.length;
      await discord.post(thread, "2번으로 할게요, 나머지는 알아서");
      await withTimeout(main.whenCalls(beforeInvalid + 1), "Main handling the non-grammar reply");
      await withTimeout(probe!.mainIdle(), "the ordinary reply to settle");
      assert.equal((await core(host).read({ kind: "ticket", ticketId }))?.questions.length, 1, "non-grammar text closes nothing");
    }

    const beforeAnswer = main.calls.length;
    const answer = await discord.post(thread, "2");
    if (interrupt) {
      assert.ok(interrupted);
      assert.equal(executor.delivered.length, 0);
      assert.equal((await core(host).read({ kind: "ticket", ticketId }))?.questions.length, 1);
      await host.close();
      host = await open(false);
      assert.deepEqual((await core(host).read({ kind: "ticket", ticketId }))?.questions, [], "startup history closed the question without a new post");
      await until(() => executor.delivered.length > 0, "the recovered delivery");
      await host.close();
      host = await open(false);
      assert.equal(history.get(thread), answer.id, "the next catch-up starts after the committed answer");
      assert.equal(executor.delivered.length, 1);
      assert.match(String(executor.delivered[0]?.input), /선택: Hold/);
      return;
    }
    await until(() => executor.delivered.some((delivery) => delivery.ticketId === ticketId && String(delivery.input).includes("선택: Hold")), "the Executor's answer delivery");
    assert.doesNotMatch(String(executor.delivered.find(item => item.ticketId === ticketId)?.input), /key: b/);
    assert.deepEqual((await core(host).read({ kind: "ticket", ticketId }))?.questions, [], "choice 2 closed the question");
    await withTimeout(probe!.mainIdle(), "the deterministic answer to settle");
    assert.equal(main.calls.length, beforeAnswer, "the numbered answer took no Main turn");

    const delivered = executor.delivered.filter((delivery) => delivery.ticketId === ticketId).length;
    await discord.replay(answer);
    await sleep(20);
    assert.equal(executor.delivered.filter((delivery) => delivery.ticketId === ticketId).length, delivered, "a replay delivers once");
    assert.equal(main.calls.length, beforeAnswer, "a replay sends nothing to Main");

    const secondAsk = await discord.post(CHANNEL_ID, "write second");
    const secondThread = secondAsk.id;
    await discord.waitUntil(() => discord.botMessages(secondThread).some((message) => message.content === "started"), "the second start line");
    const secondTicket = (await core(host).read({ kind: "open-tickets" })).find((ticket) => ticket.startThread === `discord:${secondThread}`)?.ticketId;
    assert.ok(secondTicket, "the second Ticket exists");
    await until(() => executor.started.some((assignment) => assignment.ticketId === secondTicket), "the second Executor start");
    await core(host).report({
      ticketId: secondTicket,
      state: "progress",
      text: "old card",
      interview: { questions: [{ text: "Which branch should I publish?", kind: "choice", options: OPTIONS }] },
    });
    await discord.waitUntil(() => discord.botMessages(secondThread).some((message) => message.content.includes("3. Cancel · closes the work")), "the old card");
    await withTimeout(probe!.mainIdle(), "the old card relay to settle");
    await core(host).report({
      ticketId: secondTicket,
      state: "progress",
      text: "quiet revise",
      interview: { questions: [{ text: "Which branch should I publish?", kind: "choice", options: [
        { key: "a", label: "Ship today", result: "merges now" },
        { key: "b", label: "Wait", result: "waits for a fix" },
      ] }] },
    });
    await withTimeout(probe!.mainIdle(), "the revised card relay to settle");
    const beforeStale = main.calls.length;
    await discord.post(secondThread, "3");
    await discord.waitUntil(() => discord.botMessages(secondThread).some((message) => message.content.includes("바뀌었습니다")), "the stale-card notice");
    await withTimeout(probe!.mainIdle(), "the stale notice to settle");
    const stale = discord.botMessages(secondThread).find((message) => message.content.includes("바뀌었습니다"))!;
    assert.match(stale.content, /지금 열려 있는 질문/);
    assert.match(stale.content, /1\. Ship today/);
    assert.doesNotMatch(stale.content, /\[\[pivot-card/);
    assert.equal(main.calls.length, beforeStale, "a stale reply took no Main turn");
    assert.equal((await core(host).read({ kind: "ticket", ticketId: secondTicket }))?.questions.length, 1, "the stale reply closed nothing");
    await discord.post(thread, "ask here");
    await until(() => destination !== "", "Main to ask in the first thread");
    await probe.mainIdle();
    const cards = discord.botMessages(thread).filter(message => message.content.includes("Which destination?"));
    assert.equal(cards.length, 1, "repeated reply calls post one recorded batch");
    assert.equal(discord.botMessages(CHANNEL_ID).some(message => message.content.includes("Which destination?")), false);
    assert.match(cards[0]!.content, /1\. Ship ★ · merges now[\s\S]*4\. When\?/);
    for (const field of [context.goal, context.progress, context.issue, context.evidence, context.recommendation, "Which destination?"]) assert.equal(cards[0]!.content.split(field).length, 2);
    assert.doesNotMatch(cards[0]!.content, /pivot-card|questionRef|\b(?:m1|m2|a|b|c)\b(?=:)/);
    const waiting = async () => (await core(host).read({ kind: "waiting" })).filter(q => q.source.kind === "main").map(q => q.id);
    await discord.post(thread, "2: after review");
    await until(async () => (await waiting()).join() === "m2", "only the selected Main question to close");
    await probe.mainIdle();
    assert.ok(main.calls.some(call => call.text.includes("선택: Hold / 추가 의견: after review")));
    await discord.post(thread, "4: tomorrow");
    await until(async () => !(await waiting()).length, "the original fourth slot to remain valid");
  } finally {
    await host.close();
    await host.done;
    await rm(dir, { recursive: true, force: true });
  }
});
}
