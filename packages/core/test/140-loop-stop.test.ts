// #140 (with #41 and #44): the loop stop. A Main run that sends the same tool calls round after round is told once that
// it is repeating itself, and if it goes on, the run ends, so what queued behind it reaches Main, and a person the run
// still owed an answer is asked for once more.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { REPLY_POLICY_NAME, type AgentAPI } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import type { FailpointName } from "../src/failpoints.ts";
import type { PivotEvent } from "../src/events.ts";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { call, consoleTrigger, deferred, openedIn, parseReport, parseTrigger, say, scripted, startPivot, withPivot, withTimeout, type Last, type Scripted } from "./kit.ts";
import { crashAt, fell, shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };
const STEER = /^\[pivot\] You have sent the same tool calls with the same arguments/;
const STOPPED = /^\[pivot\] call the reply tool; text you write here is not delivered/;
// A scripted Main gives up after this many repeated calls, so a run the loop stop does not end still ends.
const GIVE_UP = 12;
const READ = ["read_tickets", {}] as const;
const loopEvents = (events: readonly PivotEvent[]) => events.filter((event) => event.kind === "main-loop-steered" || event.kind === "main-loop-stopped");
const steersAt = (calls: readonly Last[]): number[] => calls.flatMap((each, index) => (STEER.test(each.text) ? [index] : []));
const lastLine = (text: string): string => text.split("\n").at(-1) ?? "";
const sentTo = (sent: readonly { threadKey: string; text: string }[]): string[][] => sent.map((each) => [each.threadKey, each.text]).sort();

// A Main that repeats read_tickets {} until it gives up, and answers the loop stop's follow-up with `reply`.
function repeatingMain() {
  let reads = 0;
  let answered = false;
  const main = scripted((last) => {
    if (STOPPED.test(last.text)) {
      answered = true;
      return call("reply", { threadKey: lastLine(last.text).replace("threads: ", ""), text: "2 open tickets" });
    }
    // The question a test asks once the loop is over, to read the whole history back in one request.
    if (answered || reads >= GIVE_UP || last.text.endsWith("how many reads?")) return say("");
    reads += 1;
    return call(...READ);
  });
  return { main, reads: () => reads };
}

test("#44 replayed: the loop is steered at 3 and ended 3 rounds later; the queued Report and person's message each reach their thread", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const firstRead = deferred();
  const queued = deferred();
  let phase: "start" | "acked" | "loop" | "answer" = "start";
  let reads = 0;
  const replies: { threadKey: string; text: string }[] = [];
  const main: Scripted = scripted(async (last, index) => {
    if (phase === "loop") {
      if (last.role === "toolResult" || STEER.test(last.text)) {
        if (reads === 1) {
          firstRead.resolve();
          await queued.promise;
        }
        if (reads >= GIVE_UP) return say("");
        reads += 1;
        return call(...READ);
      }
      phase = "answer";
    }
    if (phase === "answer") {
      // Every card placed since Main's last answer: the Report and the person's second message.
      const conversation = main.conversations[index]!;
      const placed = last.role === "user" ? conversation.slice(conversation.findLastIndex((each) => each.role === "assistant") + 1) : [];
      for (const card of placed) {
        const report = parseReport(card.text);
        const trigger = parseTrigger(card.text);
        if (report) replies.push({ threadKey: report.thread, text: `done: ${report.body}` });
        else if (trigger) replies.push({ threadKey: trigger.thread, text: "the build is green" });
      }
      const next = replies.shift();
      return next === undefined ? say("") : call("reply", next);
    }
    const trigger = phase === "start" ? parseTrigger(last.text) : undefined;
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write login.txt with one line" });
    const opened = phase === "start" ? openedIn(last) : undefined;
    if (opened) {
      phase = "acked";
      return call("reply", { threadKey: opened.thread, text: "On it" });
    }
    // The #44 shape after the ack: the model says it will end its turn and sends the same call instead, every round.
    if (phase === "acked" && last.role === "toolResult") {
      phase = "loop";
      reads = 1;
      return call(...READ);
    }
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor(), mainLoopRounds: 3, onEvent: (event) => events.push(event) }, async ({ messenger, core, probe }) => {
    await messenger.emit({ text: "fix the login form bug: write one line to login.txt" });
    await withTimeout(firstRead.promise, "Main's loop to start");
    const [ticket] = (await core.read({ kind: "tickets" })).items;
    assert.ok(ticket);
    // While Main loops, a person asks something else and the Ticket finishes: both queue behind the run, as in #44.
    await messenger.emit({ text: "is the build green?" });
    await core.report({ ticketId: ticket.ticketId, state: "ready", text: "login.txt written", evidence: "cat login.txt" });
    queued.resolve();
    await withTimeout(probe.mainIdle(), "Main to settle");

    assert.equal(reads, 6, "three repeated rounds, the steer, three more, then the end");
    assert.deepEqual(steersAt(main.calls), [5], "one steer, after the ack and three repeated rounds");
    assert.equal(main.calls.filter((each) => STOPPED.test(each.text)).length, 0, "the stopped run owed no one: the ack was sent");
    assert.deepEqual(loopEvents(events), [
      { kind: "main-loop-steered", tools: ["read_tickets"], rounds: 3 },
      { kind: "main-loop-stopped", tools: ["read_tickets"], rounds: 3 },
    ]);
    assert.deepEqual(sentTo(messenger.sent), sentTo([
      { threadKey: ticket.startThread, text: "On it" },
      { threadKey: ticket.startThread, text: "done: login.txt written" },
      { threadKey: messenger.channel, text: "the build is green" },
    ]));
  });
});

test("an addressed question the stopped run never answered is asked for once more, and Main's reply reaches the person", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const { main, reads } = repeatingMain();
  await withPivot({ main, executor: createFakeExecutor(), mainLoopRounds: 3, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await withTimeout(probe.mainIdle(), "Main to settle");
    assert.equal(reads(), 6, "steered at 3, ended at 6");
    const asked = main.calls.filter((each) => STOPPED.test(each.text));
    assert.equal(asked.length, 1, "one follow-up");
    assert.equal(lastLine(asked[0]!.text), `threads: ${messenger.channel}`);
    assert.deepEqual(sentTo(messenger.sent), [[messenger.channel, "2 open tickets"]]);
    assert.deepEqual(events.filter((event) => event.kind === "reply-nudged"), [{ kind: "reply-nudged", threadKeys: [messenger.channel] }]);
  });
});

test("a run that changes its calls is not counted: alternating calls, then new arguments; only three identical rounds in a row are", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const health = ["read_health", {}] as const;
  const rounds: (readonly [string, Record<string, unknown>])[] = [READ, health, READ, health, READ, ["read_tickets", { text: "a" }], ["read_tickets", { text: "b" }], ["read_tickets", { text: "c" }], READ, READ, READ];
  const main = scripted((last, index) => {
    if (STEER.test(last.text)) return say("");
    const next = rounds[index];
    return next === undefined ? say("") : call(next[0], next[1] as never);
  });
  await withPivot({ main, executor: createFakeExecutor(), messengerless: true, mainLoopRounds: 3, onEvent: (event) => events.push(event) }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("progress", "look around"));
    await withTimeout(probe.mainIdle(), "Main to settle");
    assert.deepEqual(steersAt(main.calls), [rounds.length], "the steer follows the last of the three identical rounds, and nothing before it");
    assert.deepEqual(loopEvents(events), [{ kind: "main-loop-steered", tools: ["read_tickets"], rounds: 3 }]);
  });
});

test("after a steer, other calls are not ended: a different tool, then changed arguments, each get a steer of their own", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const plan: (readonly [string, Record<string, unknown>])[] = [READ, READ, READ, ["read_health", {}], ["read_health", {}], ["read_health", {}], ["read_tickets", { text: "a" }], ["read_tickets", { text: "a" }], ["read_tickets", { text: "a" }]];
  let sent = 0;
  const main = scripted(() => {
    const next = plan[sent];
    sent += 1;
    return next === undefined ? say("") : call(next[0], next[1] as never);
  });
  await withPivot({ main, executor: createFakeExecutor(), messengerless: true, mainLoopRounds: 3, onEvent: (event) => events.push(event) }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("switch", "look around"));
    await withTimeout(probe.mainIdle(), "Main to settle");
    assert.deepEqual(steersAt(main.calls), [3, 6, 9], "a steer after each third identical round");
    assert.equal(main.calls.length, plan.length + 1, "every planned call ran, then the answer: the run was never ended");
    assert.deepEqual(loopEvents(events).map((event) => [event.kind, event.tools]), [
      ["main-loop-steered", ["read_tickets"]],
      ["main-loop-steered", ["read_health"]],
      ["main-loop-steered", ["read_tickets"]],
    ]);
  });
});

test("a Report between two runs starts the count again: two repeated rounds before it and three after steer only after the third", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  let run = 0;
  let reads = 0;
  const main = scripted((last) => {
    if (STEER.test(last.text)) return say("");
    if (parseTrigger(last.text)) return call("create_ticket", { triggerRef: parseTrigger(last.text)!.ref, brief: "count the open invoices" });
    if (openedIn(last) || parseReport(last.text)) {
      run += 1;
      reads = 0;
    }
    if (openedIn(last) || parseReport(last.text) || last.role === "toolResult") {
      if (reads >= (run === 1 ? 2 : GIVE_UP)) return say("");
      reads += 1;
      return call(...READ);
    }
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor(), mainLoopRounds: 3, onEvent: (event) => events.push(event) }, async ({ messenger, core, probe }) => {
    await messenger.emit({ text: "count the open invoices" });
    await withTimeout(probe.mainIdle(), "the first run to end");
    assert.deepEqual(steersAt(main.calls), [], "two repeated rounds are under the count");
    const [ticket] = (await core.read({ kind: "tickets" })).items;
    assert.ok(ticket);
    await core.report({ ticketId: ticket.ticketId, state: "ready", text: "12 invoices are open", evidence: "the invoice list" });
    await withTimeout(probe.mainIdle(), "the second run to end");
    const relay = main.calls.findIndex((each) => parseReport(each.text) !== undefined);
    assert.deepEqual(steersAt(main.calls), [relay + 3], "steered after the Report's run repeated three rounds, not after the fourth read overall");
    assert.deepEqual(loopEvents(events), [{ kind: "main-loop-steered", tools: ["read_tickets"], rounds: 3 }]);
  });
});

// The steer's own way out: Main stops calling tools and ends with no text right after the warning, though it still owes
// the person an answer. The run ended as an answer, so the reply nudge would skip it (no text); the settle hook asks once.
test("a run that ends with no text right after the steer, owing an answer, is asked once and the reply reaches the person", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  let reads = 0;
  const main = scripted((last) => {
    if (STOPPED.test(last.text)) return call("reply", { threadKey: lastLine(last.text).replace("threads: ", ""), text: "2 open tickets" });
    if (STEER.test(last.text) || (last.role === "toolResult" && reads >= 3)) return say("");
    if (last.role === "toolResult" || parseTrigger(last.text)) {
      reads += 1;
      return call(...READ);
    }
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor(), mainLoopRounds: 3, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await withTimeout(probe.mainIdle(), "Main to settle");
    assert.equal(reads, 3);
    assert.deepEqual(steersAt(main.calls), [3]);
    assert.equal(main.calls.filter((each) => STOPPED.test(each.text)).length, 1, "one follow-up");
    assert.deepEqual(sentTo(messenger.sent), [[messenger.channel, "2 open tickets"]]);
    assert.deepEqual(loopEvents(events), [{ kind: "main-loop-steered", tools: ["read_tickets"], rounds: 3 }]);
  });
});

// Model-written arguments in another key order are the same call, before the steer and after it.
test("the same arguments in another key order count as the same call: steered at 3, ended 3 rounds later", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const forward = { text: "x", limit: 1, status: ["working", "completed"] };
  const backward = { status: ["working", "completed"], limit: 1, text: "x" };
  const plan = [forward, backward, forward, backward, forward, backward, forward, backward, forward];
  let sent = 0;
  const main = scripted(() => {
    const next = plan[sent];
    sent += 1;
    return next === undefined ? say("") : call("read_tickets", next as never);
  });
  await withPivot({ main, executor: createFakeExecutor(), messengerless: true, mainLoopRounds: 3, onEvent: (event) => events.push(event) }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("reordered", "look around"));
    await withTimeout(probe.mainIdle(), "Main to settle");
    assert.deepEqual(steersAt(main.calls), [3]);
    assert.equal(sent, 6, "the sixth repeated round ended the run");
    assert.deepEqual(loopEvents(events).map((event) => event.kind), ["main-loop-steered", "main-loop-stopped"]);
  });
});

// Main repeats read_tickets five times and answers. Every transcript context the faux provider receives is recorded (system
// sections, tools, every message with its tool calls and results); provider options are not.
async function loopRequests(mainLoopRounds: number | undefined) {
  const events: PivotEvent[] = [];
  // Fixed tool call ids, so the faux provider's random ones do not differ between the two runs.
  const inner = scripted((_last, index) => (index < 5 ? fauxAssistantMessage([fauxToolCall(...READ, { id: `read-${index}` })], { stopReason: "toolUse" }) : say("five reads, nothing new")));
  const requests: unknown[] = [];
  const factory: FauxResponseFactory = (context, ...rest) => {
    requests.push(wallClockFree(context));
    return inner.factory(context, ...rest);
  };
  await withPivot({ main: { ...inner, factory }, executor: createFakeExecutor(), messengerless: true, now: () => 1_000_000, ...(mainLoopRounds === undefined ? {} : { mainLoopRounds }), onEvent: (event) => events.push(event) }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("off", "read the tickets"));
    await withTimeout(probe.mainIdle(), "Main to settle");
  });
  return { requests, events: loopEvents(events) };
}

// What this compares: the transcript contexts the model is sent with the setting absent and with 0, on this code, less the
// wall-clock stamps below. Not raw request bytes, not provider options, and not the code before the loop stop existed.
test("off, absent or 0: a repeating run is never steered or ended, and the model's contexts match between absent and 0", OPTIONS, async () => {
  const absent = await loopRequests(undefined);
  const zero = await loopRequests(0);
  assert.equal(absent.requests.length, 6, "five reads and the answer, nothing in between");
  assert.deepEqual(zero.requests, absent.requests);
  assert.equal(JSON.stringify(absent.requests).includes("[pivot] You have sent"), false);
  assert.deepEqual([absent.events, zero.events], [[], []]);
});

// The whole request as the faux provider receives it (system sections, tools, every message with its tool calls and
// results), less what the provider stamps from the wall clock on the assistant messages it wrote: `timestamp` and
// `durationMs`. The Harness clock is fixed, so everything else is compared.
function wallClockFree(context: Parameters<FauxResponseFactory>[0]): unknown {
  const copy = JSON.parse(JSON.stringify(context)) as { messages: { role: string; timestamp?: number; durationMs?: number }[] };
  for (const message of copy.messages) if (message.role === "assistant") Object.assign(message, { timestamp: 0, durationMs: 0 });
  return copy;
}

test("the count is read at each open: a Main Session made with the loop stop off gets it when reopened with 2", OPTIONS, async () => {
  // Each open closes only its shield, so the second open finds the first one's Main Session.
  const base = new MemoryStorage();
  const before = repeatingMain();
  await withPivot({ main: before.main, executor: createFakeExecutor(), messengerless: true, storage: shield(base), mainLoopRounds: 0 }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("before", "read the tickets"));
    await withTimeout(probe.mainIdle(), "the first Main to settle");
  });
  assert.deepEqual(steersAt(before.main.calls), [], "off: the run repeats until the script gives up");
  assert.equal(before.reads(), GIVE_UP);

  const events: PivotEvent[] = [];
  const after = repeatingMain();
  await withPivot({ main: after.main, executor: createFakeExecutor(), messengerless: true, storage: shield(base), mainLoopRounds: 2, onEvent: (event) => events.push(event) }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("after", "read the tickets again"));
    await withTimeout(probe.mainIdle(), "the reopened Main to settle");
  });
  assert.deepEqual(steersAt(after.main.calls), [2], "steered after two repeated rounds");
  assert.equal(after.reads(), 4, "and ended two rounds after the steer");
  assert.deepEqual(loopEvents(events), [
    { kind: "main-loop-steered", tools: ["read_tickets"], rounds: 2 },
    { kind: "main-loop-stopped", tools: ["read_tickets"], rounds: 2 },
  ]);
});

// A crash while the loop stop's task is outstanding: before it commits, or after it committed and before the round acts on
// it; at its first run (the steer) and its second (the end). Recovery finishes the round once: one steer, no lost end.
const CRASHES: readonly (readonly [FailpointName, number])[] = [
  ["loop-stop.before-commit", 1],
  ["loop-stop.after-commit", 1],
  ["loop-stop.before-commit", 2],
  ["loop-stop.after-commit", 2],
];
for (const [point, hit] of CRASHES) {
  test(`a crash at ${point}#${hit} neither steers twice nor loses the end`, OPTIONS, async () => {
    const base = new MemoryStorage();
    const crash = crashAt(point, hit);
    const first = repeatingMain();
    const crashed = await startPivot({ main: first.main, executor: createFakeExecutor(), messengerless: true, storage: crash.wrap(base), testHooks: crash.hooks, mainLoopRounds: 2 });
    await crashed.core.receive(consoleTrigger("loop", "read the tickets"));
    await fell(crashed, crash);

    // The reopened Main goes on repeating if it is asked again; a question afterwards shows the whole history.
    const second = repeatingMain();
    const reopened = await startPivot({ main: second.main, executor: createFakeExecutor(), messengerless: true, storage: shield(base), mainLoopRounds: 2 });
    try {
      await withTimeout(reopened.probe.mainIdle(), "the recovered run to end");
      await reopened.core.receive(consoleTrigger("count", "how many reads?"));
      await withTimeout(reopened.probe.mainIdle(), "the question to be answered");
      const history = second.main.conversations.at(-1)!;
      assert.equal(history.filter((each) => each.role === "toolResult").length, 4, "two rounds, the steer, two more, then the end");
      assert.equal(history.filter((each) => STEER.test(each.text)).length, 1, "one steer");
    } finally {
      await reopened.stop();
    }
  });
}

// The end was committed (its marker with it) and the process died before the run ended; the next open has the loop stop
// off, or a larger count under which the old rounds would not have ended. The run still ends, and the person the run
// owed is asked for once: settling reads the marker, never the count.
for (const reopenedWith of [0, 5]) {
  test(`a stop committed before a crash settles the owed answer on a reopen with loopRounds ${reopenedWith}`, OPTIONS, async () => {
    const base = new MemoryStorage();
    const messenger = createFakeMessenger();
    const crash = crashAt("loop-stop.after-commit", 2);
    const first = repeatingMain();
    const crashed = await startPivot({ main: first.main, executor: createFakeExecutor(), messenger, storage: crash.wrap(base), testHooks: crash.hooks, mainLoopRounds: 2 });
    void messenger.emit({ text: "how many tickets are open?" }).catch(() => undefined);
    await fell(crashed, crash);
    assert.equal(first.reads(), 4);

    const second = repeatingMain();
    const summaries: unknown[] = [];
    const mainAgent: AgentAPI["durable"] = { name: REPLY_POLICY_NAME, replyPolicy: (summary) => {
      summaries.push(summary);
      return "call the reply tool; text you write here is not delivered";
    } };
    const reopened = await startPivot({ main: second.main, executor: createFakeExecutor(), messenger, storage: shield(base), mainLoopRounds: reopenedWith,
      ...(reopenedWith === 0 ? {} : { mainAgent }),
    });
    try {
      await withTimeout(reopened.probe.mainIdle(), "the recovered run to end");
      assert.deepEqual(summaries, reopenedWith === 0 ? [] : [{ ending: "loop", unanswered: 1 }]);
      assert.equal(second.reads(), 0, "the run ended without another request to repeat");
      assert.equal(second.main.calls.filter((each) => STOPPED.test(each.text)).length, 1, "one follow-up");
      assert.deepEqual(sentTo(messenger.sent), [[messenger.channel, "2 open tickets"]]);
    } finally {
      await reopened.stop();
    }
  });
}
