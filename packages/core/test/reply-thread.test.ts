// Main's `reply` while it answers a Report goes to that Ticket's threads only (60ec146 left this to the prompt, and Main
// still posted results in the channel the request came from). A progress Report no longer names where the person last
// wrote, so a heartbeat is passed on in the Ticket's own thread.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, observedTelemetry, parseReport, say, scripted, SOURCE, whenAssigned, withPivot, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const until = async (what: string, check: () => boolean) =>
  withTimeout(
    (async () => {
      while (!check()) await new Promise((resolve) => setTimeout(resolve, 10));
    })(),
    what,
  );

// A Main that answers every Report in `target(report)`, and records what the tool said.
function mainReplyingIn(target: (report: { readonly thread: string }, channel: string) => string, channel: string) {
  return scripted((last) => {
    if (last.role === "toolResult") return say("");
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: target(report, channel), text: report.body });
    return say("");
  });
}

async function openOne(pivot: Parameters<Parameters<typeof withPivot>[1]>[0], telemetry: ReturnType<typeof observedTelemetry>) {
  const trigger = await pivot.messenger.emit({ text: "write hello.txt" });
  await pivot.probe.mainIdle();
  const created = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
  await whenAssigned(pivot, telemetry, created.ticketId);
  return created;
}

test("RT1: a reply answering a Report in the request's channel is refused and posts nothing", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const main = mainReplyingIn((_report, channel) => channel, "fake:channel");
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { ticketId } = await openOne(pivot, telemetry);
    await pivot.core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await until("the reply's tool result", () => main.calls.some((c) => c.role === "toolResult"));
    const result = main.calls.find((c) => c.role === "toolResult")!;
    assert.match(result.text, /^wrong_thread: /);
    assert.ok(result.text.includes(pivot.messenger.openedThreads[0]!.threadKey), "it names the thread to use");
    assert.deepEqual(pivot.messenger.posts(pivot.messenger.channel), [], "nothing reached the channel");
  });
});

test("RT2: the same reply in the Ticket's thread goes out", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const main = mainReplyingIn((report) => report.thread, "fake:channel");
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { ticketId, startThread } = await openOne(pivot, telemetry);
    await pivot.core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await until("the result in the thread", () => pivot.messenger.posts(startThread).some((post) => post.text === "wrote hello.txt"));
  });
});

test("RT3: after a person's message the reply may go anywhere (a chat answer in the channel)", OPTIONS, async () => {
  const main = scripted((last) => (last.role === "user" && last.text.startsWith("[trigger ") ? call("reply", { threadKey: "fake:channel", text: "hi back" }) : say("")));
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "hello" });
    await probe.mainIdle();
    assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), ["hi back"]);
  });
});

test("RT4: a progress Report names no 'latest message from' thread; a ready one still does after a follow-up", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const main = scripted(() => say(""));
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { ticketId } = await openOne(pivot, telemetry);
    const follow = await pivot.messenger.emit({ text: "and also this" });
    await pivot.probe.mainIdle();
    await pivot.core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId });
    await pivot.core.report({ ticketId, state: "progress", text: "halfway" });
    await pivot.probe.mainIdle();
    const progress = main.calls.find((c) => c.text.startsWith("[report ") && c.text.includes("state: progress"));
    assert.ok(progress);
    assert.doesNotMatch(progress.text, /latest message from/);
    await pivot.core.report({ ticketId, state: "ready", text: "done" });
    await until("the ready relay", () => main.calls.some((c) => c.text.startsWith("[report ") && c.text.includes("state: ready")));
    const ready = main.calls.find((c) => c.text.startsWith("[report ") && c.text.includes("state: ready"))!;
    assert.match(ready.text, /latest message from fake:channel/);
  });
});
