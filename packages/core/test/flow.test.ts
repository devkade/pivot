import assert from "node:assert/strict";
import { test } from "node:test";
import { expandReportSurface, type ExecutorConversation, type ExecutorExtension } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../src/ids.ts";
import { assertRecovered, crashAndReopen } from "./recovery-kit.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, mainThatAnswersInText, observedTelemetry, parseReport, parseTrigger, say, scripted, SOURCE, withPivot, withTimeout } from "./kit.ts";
import { REPORT_SURFACE } from "./report-surface-fixture.ts";

const OPTIONS = { timeout: 30_000 };

function profileExecutor(options: { readonly submit: boolean }) {
  const conversations: ExecutorConversation[] = [];
  const extension: ExecutorExtension = {
    kind: "executor",
    name: "profile-executor",
    description: "A test executor.",
    agentProfile: () => ({ extensions: [], prompt: "Do the work, check it, report ready.", workDir: "/tmp/pivot-core-test" }),
    async start(assignment, context) {
      const conversation = context.conversation;
      assert.ok(conversation, "an executor with an agentProfile gets a conversation");
      conversations.push(conversation);
      if (options.submit) await conversation.submit(assignment.brief, "assign:1");
    },
    async deliver() {},
    async stop() {},
  };
  return { extension, conversations };
}

function mainThatRelays() {
  return scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
}

// The SDK's field for this text was called `instructions` before the rename to `prompt`. An extension built against the old
// name keeps working: the core reads it through `profilePrompt`, so a Ticket's conversation still gets the extension's text.
test("an Executor extension that still names its prompt text `instructions` reaches its Ticket through the alias", OPTIONS, async () => {
  const base = profileExecutor({ submit: false });
  const legacy: ExecutorExtension = {
    ...base.extension,
    agentProfile: () => ({ extensions: [], instructions: "Do the work, check it, report ready.", workDir: "/tmp/pivot-core-test" }),
  };
  const ticketId = ticketIdOf(CONSOLE_SOURCE, "legacy-profile", 0);
  await withPivot({ main: mainThatAnswersInText(), executor: legacy, messengerless: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("legacy-profile", "please write hello.txt"));
    await probe.mainIdle();
    assert.match((await probe.executorPrompt(ticketId)) ?? "", /Do the work, check it, report ready\./);
  });
});

test("a Ticket flows from a Trigger to a relayed result and a sealed Executor conversation", OPTIONS, async () => {
  const main = mainThatRelays();
  const exec = scripted((last) =>
    last.role === "toolResult"
      ? say("finished")
      : call("report", { state: "ready", text: "hello.txt written", evidence: "cat hello.txt printed hi", surface: REPORT_SURFACE }),
  );
  const { extension, conversations } = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry }, async ({ core, messenger, execFaux }) => {
    const trigger = await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 2);

    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const thread = messenger.openedThreads[0]!.threadKey;
    const [ack, result, ...rest] = messenger.posts(thread);
    assert.ok(ack?.messageId?.startsWith("ack:"), "the ack opens the new thread");
    assert.equal(result?.text, "hello.txt written");
    assert.deepEqual(rest, [], "the result was posted exactly once");

    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
    assert.equal(view?.assignments, 1);
    assert.equal(view?.outcome?.text, "hello.txt written");
    assert.equal(view?.outcome?.evidence, "cat hello.txt printed hi");
    const expanded = expandReportSurface(REPORT_SURFACE);
    assert.deepEqual(view?.latestReport?.surface, expanded);
    const relay = (await core.entries({ conversation: "main" })).items.find((entry) => entry.kind === "report");
    assert.deepEqual(relay?.surface, expanded);
    assert.doesNotMatch(relay?.text ?? "", /Private console lead/);
    assert.deepEqual(expanded.messages[1].updateComponents.components[0].children, ["lead", "how", "changed", "picture", "commands", "next", "differences"]);
    assert.deepEqual(await core.read({ kind: "open-tickets" }), []);

    assert.equal((await core.read({ kind: "receipt", messageId: ack!.messageId! }))?.status, "sent");
    assert.equal((await core.read({ kind: "receipt", messageId: result!.messageId! }))?.status, "sent");

    const calls = execFaux.state.callCount;
    assert.equal(calls, 2, "one model call for the report, one for the closing answer");
    const late = await (await conversations[0]!.submit("one more thing", "late:1")).outcome;
    assert.deepEqual(late, { status: "unanswered", reported: false, reason: "no_model" }, "a sealed conversation runs nothing: the run ended because it has no model");
    assert.equal(execFaux.state.callCount, calls, "a sealed conversation makes no model call");
  });
});

test("telemetry sees receive, route, ticket and outbox spans", OPTIONS, async () => {
  const main = mainThatRelays();
  const executor = createFakeExecutor();
  const telemetry = observedTelemetry();
  executor.script(ticketIdOf(SOURCE, "msg-1", 0), [{ state: "ready", text: "done" }]);
  await withPivot({ main, executor, telemetry }, async ({ messenger }) => {
    await messenger.emit({ text: "do it" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 2);
    const names = new Set(telemetry.inner.getSpans().map((span) => span.name));
    for (const name of ["pivot.receive", "pivot.route", "pivot.ticket", "pivot.outbox.send"]) {
      assert.ok(names.has(name), `a ${name} span was recorded`);
    }
    assert.ok(telemetry.inner.getSpans().filter((span) => span.name === "pivot.ticket").every((span) => span.settled));
  });
});

test("without a reopen nothing re-enters the start phase: Recovery runs at open, so an unstarted Assignment waits for it", OPTIONS, async () => {
  const main = mainThatRelays();
  const exec = scripted(() => say("unused"));
  const { extension } = profileExecutor({ submit: false });
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry }, async ({ core, messenger, execFaux }) => {
    const trigger = await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.outbox.send");
    await withTimeout(main.whenCalls(2), "the Main Session's turn");
    const view = await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) });
    assert.equal(view?.stage, "open");
    assert.equal(view?.assignments, 1);
    assert.equal(execFaux.state.callCount, 0, "no Assignment ever ran; the pass that starts it runs at open");
  });
});

test("S2: an Assignment interrupted before its first submit is resumed by Recovery and runs once", OPTIONS, async () => {
  const recovered = await crashAndReopen("ticket.after-start-commit");
  try {
    await assertRecovered(recovered);
    assert.equal(recovered.conversations.length, 1, "extension.start was called once, by the recovery pass");
    assert.equal(recovered.pivot.execFaux.state.callCount, 2, "the Assignment ran once: one report call, one closing answer");
    const pass = recovered.telemetry.inner.getSpans().find((span) => span.name === "pivot.recovery");
    assert.equal(pass?.attributes?.assignments, 1);
  } finally {
    await recovered.pivot.stop();
  }
});
