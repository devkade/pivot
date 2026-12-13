import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { ExecutorExtension, ExecutorInput, Report } from "@pivot/extension-api";
import { makeAssignment } from "@pivot/extension-api/testing";
import { assignmentInput, builtinExecutorPrompt } from "../src/builtin-executor.ts";
import { SELF_CHECK_TEXT } from "../src/builtin-self-check.ts";
import { languageName, languageOf } from "../src/language.ts";
import { reportLanguageLine } from "../src/messages.ts";
import { addedReportLanguage, placeDelivered } from "../src/place.ts";
import { makeBuiltinAdapter } from "./builtin-adapter.ts";
import { call, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, scripted, startPivot, withPivot, workDirEnv } from "./kit.ts";
import { shield } from "./recovery-kit.ts";
import type { Last, Scripted } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

// What the Executor writes is what a person reads: the language is read off the message the person wrote, because the
// brief beside it is Main's text and may be in another one. A Korean request used to be answered in English.
const KOREAN_REQUEST = "왜 보고서가 계속 영어로 오는데, 이 부분 좀 고쳐줘";
const ENGLISH_REQUEST = "Please make reports come in the right language.";
const KOREAN_LINE = "Report language: Korean (ko).";
const ENGLISH_LINE = "Report language: English (en).";
// An assignment or delivery that carried a language line would start one this way; the prompt's own rule writes the
// words `Report language:` in backticks and no space, so only a real line matches.
const LINE_MARK = "Report language: ";

test("a request in a script that names one language is read as that language, however many English words it borrows", () => {
  assert.equal(languageOf(KOREAN_REQUEST), "ko");
  assert.equal(languageOf("PR CI가 빨간색인데 executor prompt를 고쳐줘"), "ko");
  assert.equal(languageOf("こんにちは、テストです"), "ja");
  assert.equal(languageOf("你好，请修复这个错误"), "zh");
  assert.equal(languageOf("Привет, исправь ошибку"), "ru");
  assert.equal(languageOf("Please make reports come in the right language."), "en");
});

test("a message with no letters, or a single one, decides no language at all", () => {
  for (const text of ["", "   ", "42", "+1 555 0100", "a", "가"]) assert.equal(languageOf(text), undefined, JSON.stringify(text));
});

// The line names the language and says nothing else: the rule it serves is written once, in the Executor's own prompt, so
// the same instruction is never repeated to a model that reads both.
test("the Ticket's language is one short line, and the rule that uses it is in the Executor's prompt alone", () => {
  assert.equal(reportLanguageLine("ko"), KOREAN_LINE);
  assert.equal(reportLanguageLine("en"), ENGLISH_LINE);
  // A tag the name table does not know is still named, as the tag it is: only this table would be guessing.
  assert.equal(reportLanguageLine("cs"), "Report language: cs (a BCP 47 language tag).");
  assert.equal(languageName("ja"), "Japanese");
  assert.equal(languageName("cs"), "cs");
  assert.ok(reportLanguageLine("ko").length < 40, "the line is one short clause, not the instruction");
  assert.ok(!reportLanguageLine("ko").includes("Report's text"), "the instruction is not in the line");
  assert.match(builtinExecutorPrompt(), /`Report language:` line/);
  assert.match(builtinExecutorPrompt(), /language of the person's own messages/);
  // The instruction is in the prompt once: a second copy is text a model must reconcile with the first.
  assert.equal(builtinExecutorPrompt().split("Write what the person reads from you").length - 1, 1);
});

test("an Assignment is the brief and the self-check's text, with no language sentence riding on it", () => {
  const assignment = makeAssignment({ brief: "Fix the report language." });
  assert.equal(assignmentInput(assignment, false), `Fix the report language.\n\n${SELF_CHECK_TEXT}`);
});

// A scripted model (and an Executor of its own) reads the first line of the Assignment for the task: a Korean e2e fixture
// matches `/^Write (\S+) containing (\S+)/` on it, and the first version of this change broke every one of those suites by
// putting the language first.
test("the brief's first line is untouched, so a reader that matches it from the start still finds it", () => {
  const text = assignmentInput(makeAssignment({ brief: "Write hello.txt containing hi" }), false);
  assert.ok(typeof text === "string");
  assert.match(text, /^Write hello\.txt containing hi/);
});

test("a follow-up reaches the Executor as the person wrote it, with no language sentence appended", async () => {
  const adapter = makeBuiltinAdapter();
  const reports: Report[] = [];
  const base = adapter.contextFor({ async report(report) { reports.push(report); }, async progress() { return "relayed" as const; } }, "t1", "ko");
  adapter.driver.script("t1", [{ state: "idle", text: "noted" }]);
  await adapter.extension.deliver("t1", "also check the tests", base, { key: "k1" });
  await adapter.driver.settle();
  const [submission] = adapter.conversationFor("t1").submissions;
  assert.equal(submission?.submissionKey, "deliver:k1");
  assert.equal(submission?.input, "also check the tests", "the message is byte for byte what the person sent");
  assert.deepEqual(reports.map((report) => report.text), ["noted"]);
});

test("a follow-up with images keeps its parts and gains no text part", async () => {
  const adapter = makeBuiltinAdapter();
  const base = adapter.contextFor({ async report() {}, async progress() { return "relayed" as const; } }, "t1", "ko");
  adapter.driver.script("t1", [{ state: "idle", text: "noted" }]);
  const input = [{ type: "text" as const, text: "look" }, { type: "image" as const, data: "AA==", mimeType: "image/png" }];
  await adapter.extension.deliver("t1", input, base, { key: "picture" });
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions[0]?.input, input);
  assert.equal(input.length, 2, "the caller's parts were not mutated");
});

// The conversation's instructions gain the line once, and never a second time: a resumed period and a delivery both run
// through the same place check (place.ts `addedReportLanguage`).
const OLD_RULE =
  "Write what the person reads from you (a Report's text, its questions and its progress reports) in the language the person wrote in; code, identifiers, commands, paths and quoted text stay as they are.";

test("the language line is added to instructions that lack it and left alone when they have it", () => {
  assert.equal(addedReportLanguage(undefined, "ko"), KOREAN_LINE);
  assert.equal(addedReportLanguage("You are a Pivot Executor Session.", "ko"), `You are a Pivot Executor Session.\n\n${KOREAN_LINE}`);
  assert.equal(addedReportLanguage(`You are a Pivot Executor Session.\n\n${KOREAN_LINE}`, "ko"), undefined, "already there");
  assert.equal(addedReportLanguage("You are a Pivot Executor Session.", undefined), undefined, "a Ticket that names no language adds nothing");
});

// A conversation created before the line existed still holds the rule it replaced, and that rule sends a follow-up in
// another language into that language. It is brought to the current rule in the same write that adds the line.
test("a conversation with the rule this line replaced is brought to the current rule", () => {
  const updated = addedReportLanguage(`You are a Pivot Executor Session.\n${OLD_RULE}\nWork toward the deliverable.`, "ko");
  assert.ok(updated !== undefined);
  assert.ok(!updated.includes(OLD_RULE), "the old rule is gone");
  assert.match(updated, /\nWrite what the person reads from you \(a Report's text, its evidence/);
  assert.ok(updated.includes(`\n\n${KOREAN_LINE}`), "and the Ticket's language is named once");
  assert.match(updated, /\nWork toward the deliverable\.\n/);
});

// The delivery path of a Ticket that already works in its worktree: it gains the line without the host's git being asked
// again, which is the case the start path never sees (an open period takes deliveries, not a start).
test("a worktree Ticket opened before the line existed gains it on a delivery, without a worktree retry", async () => {
  const agent = { cwd: "/work/t1/repo", instructions: `You are a Pivot Executor Session.\n${OLD_RULE}` };
  const prepares: unknown[] = [];
  const runtime = {
    executors: { of: () => ({ extension: { agentProfile: () => ({ extensions: [], prompt: "role", workDir: "/work/t1" }) } }) },
    options: { workspaces: { prepare: async (input: unknown) => { prepares.push(input); throw new Error("no git for a delivery"); } } },
    harness: {
      snapshot: async () => agent,
      commit: async (body: (tx: unknown) => Promise<void>) => body({ doc: async () => agent }),
    },
  };
  const input = { ticketId: "t1", brief: "work", base: 0, reportLanguage: "ko", workspace: { root: "/src/repo", branch: "pivot/t1" } };
  await placeDelivered(runtime as never, input as never, 1 as never);
  assert.deepEqual(prepares, [], "the conversation stays where it is");
  assert.ok(!agent.instructions.includes(OLD_RULE), "the old rule is gone");
  assert.ok(agent.instructions.includes(`\n\n${KOREAN_LINE}`), agent.instructions);
  assert.match(agent.instructions, /\nWrite what the person reads from you \(a Report's text, its evidence/);
  // A second delivery finds the line and writes nothing.
  const again = addedReportLanguage(agent.instructions, "ko");
  assert.equal(again, undefined);
});

// What the built-in Executor's conversation actually reads, system prompt included: `Scripted` keeps only the last
// non-system message of each request, so this wrapper keeps the whole list (as instructions-notice.test.ts does).
interface Recorded {
  readonly model: Scripted;
  readonly requests: Message[][];
}

function recording(router: (last: Last, index: number) => AssistantMessage): Recorded {
  const base = scripted(router);
  const requests: Message[][] = [];
  return {
    requests,
    model: {
      ...base,
      factory: (context, ...rest) => {
        requests.push([...context.messages]);
        return base.factory(context, ...rest);
      },
    },
  };
}

const textOf = (message: Message): string =>
  typeof message.content === "string" ? message.content : (message.content as { type: string; text?: string }[]).map((part) => part.text ?? "").join("");

// The prompt a request carries: its own system message's sections, replayed in order the way Durable patches them, so a
// section sent once is not counted twice and a section replaced is read as its newest text.
function promptOf(messages: readonly Message[]): string {
  const sections = new Map<string, string | null>();
  for (const message of messages) {
    if (message.role !== "system") continue;
    for (const [key, value] of Object.entries(message.sections ?? {})) sections.set(key, value);
  }
  return [...sections.values()].filter((value): value is string => typeof value === "string").join("\n\n");
}

const userTextsOf = (messages: readonly Message[]): string[] => messages.filter((message) => message.role !== "system").map(textOf);

const countOf = (text: string, needle: string): number => text.split(needle).length - 1;

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-language-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A Ticket opened from `request` and driven to a ready Report: the Executor's requests are what a model actually read,
// which is where the language has to be for every later message to follow it.
async function ticketRequests(config: { readonly request: string; readonly reportLanguage?: string }): Promise<{ readonly requests: Message[][]; readonly ticketId: string }> {
  let requests: Message[][] = [];
  let ticketId = "";
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    const exec = recording((last) =>
      last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "nothing to run" }),
    );
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot(
      {
        main: mainThatAnswersInText(),
        exec: exec.model,
        builtin,
        env: workDirEnv,
        telemetry,
        messengerless: true,
        ...(config.reportLanguage === undefined ? {} : { reportLanguage: config.reportLanguage }),
      },
      async ({ core }) => {
        await core.receive(consoleTrigger("k1", config.request));
        await telemetry.waitEnded("pivot.ticket");
        requests = exec.requests;
        ticketId = (await core.read({ kind: "tickets" })).items[0]?.ticketId ?? "";
      },
    );
  });
  return { requests, ticketId };
}

test("a Korean request names Korean once, in the Executor's prompt, and never in its brief", OPTIONS, async () => {
  const { requests } = await ticketRequests({ request: KOREAN_REQUEST });
  const first = requests[0];
  assert.ok(first, "the Executor was asked");
  const prompt = promptOf(first);
  assert.equal(countOf(prompt, KOREAN_LINE), 1, "one line, once");
  for (const text of userTextsOf(first)) assert.ok(!text.includes(LINE_MARK), `no message repeats the line: ${text.slice(0, 120)}`);
  assert.ok(textOf(first.find((message) => message.role === "user")!).startsWith("write hello.txt containing hi"), "the brief is still first");
});

test("an English request names English, so the line is there for every Ticket", OPTIONS, async () => {
  const { requests } = await ticketRequests({ request: ENGLISH_REQUEST });
  assert.equal(countOf(promptOf(requests[0]!), ENGLISH_LINE), 1);
});

test("the instance's reportLanguage outranks what the request says", OPTIONS, async () => {
  const { requests } = await ticketRequests({ request: KOREAN_REQUEST, reportLanguage: "en" });
  const prompt = promptOf(requests[0]!);
  assert.equal(countOf(prompt, ENGLISH_LINE), 1);
  assert.equal(countOf(prompt, "Korean"), 0, "the request's own language is not named too");
});

test("a request too short to name a language adds no line, and the prompt's own rule decides", OPTIONS, async () => {
  const { requests } = await ticketRequests({ request: "42" });
  assert.equal(countOf(promptOf(requests[0]!), LINE_MARK), 0);
});

// The person's follow-up may be in another language than the Ticket's opening; the Ticket's language is what stays, and
// the follow-up reaches the Executor exactly as it was written.
test("a follow-up in another language keeps the Ticket's language and arrives unchanged", OPTIONS, async () => {
  const FOLLOW_UP = "please also run the full test suite";
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    let reported = 0;
    const exec = recording((last) =>
      last.role === "toolResult"
        ? say("done")
        : reported++ === 0
          ? call("report", { state: "ready", text: "done", evidence: "nothing to run" })
          : call("report", { state: "ready", text: "done too", evidence: "nothing else" }),
    );
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot(
      { main: mainThatAnswersInText(), exec: exec.model, builtin, env: workDirEnv, telemetry, messengerless: true },
      async ({ core }) => {
        await core.receive(consoleTrigger("k1", KOREAN_REQUEST));
        await telemetry.waitEnded("pivot.ticket");
        const ticketId = (await core.read({ kind: "tickets" })).items[0]?.ticketId ?? "";
        const before = exec.requests.length;
        await core.receive(consoleTrigger("k2", FOLLOW_UP), { deliverTo: ticketId });
        await telemetry.waitEnded("pivot.ticket", 2);
        const later = exec.requests.slice(before);
        assert.ok(later.length > 0, "the follow-up reached the Executor");
        for (const request of later) {
          assert.equal(countOf(promptOf(request), KOREAN_LINE), 1, "the Ticket's language is still Korean, once");
          assert.ok(userTextsOf(request).some((text) => text.includes(FOLLOW_UP)), "the person's words arrived");
          for (const text of userTextsOf(request)) assert.ok(!text.includes(LINE_MARK), "and no line rides on a message");
        }
      },
    );
  });
});

// Two Tickets of one Pivot keep their own languages: the line lives in each Ticket's own conversation, never in a shared
// place a second Ticket could read.
test("two Tickets in one Pivot each keep their own language", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    const exec = recording((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "ok" })));
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot(
      { main: mainThatAnswersInText(), exec: exec.model, builtin, env: workDirEnv, telemetry, messengerless: true },
      async ({ core }) => {
        await core.receive(consoleTrigger("k1", KOREAN_REQUEST));
        await telemetry.waitEnded("pivot.ticket");
        const koreanTicket = (await core.read({ kind: "tickets" })).items[0]?.ticketId ?? "";
        await core.receive(consoleTrigger("k2", ENGLISH_REQUEST));
        await telemetry.waitEnded("pivot.ticket", 2);
        const tickets = (await core.read({ kind: "tickets" })).items;
        assert.equal(tickets.length, 2);
        const prompts = new Map(tickets.map((ticket) => [ticket.ticketId, [] as string[]]));
        // Each request's prompt names its own work directory, which is the only thing telling two Tickets' conversations apart.
        for (const request of exec.requests) {
          const prompt = promptOf(request);
          const ticket = tickets.find((candidate) => prompt.includes(`/${candidate.ticketId}.`));
          if (ticket) prompts.get(ticket.ticketId)!.push(prompt);
        }
        for (const [ticketId, seen] of prompts) {
          assert.ok(seen.length > 0, `Ticket ${ticketId} was asked`);
          const joined = seen.join("\n\n");
          const own = ticketId === koreanTicket ? KOREAN_LINE : ENGLISH_LINE;
          const other = ticketId === koreanTicket ? ENGLISH_LINE : KOREAN_LINE;
          assert.equal(countOf(joined, own), 1, `Ticket ${ticketId} keeps its own language`);
          assert.equal(countOf(joined, other), 0, `Ticket ${ticketId} never names the other Ticket's language`);
        }
      },
    );
  });
});

// A compaction folds the earlier messages into a summary and hands the model a new context. The language is in that
// prompt, not in the folded messages, so it survives with no re-sending: the promise a per-message sentence could not keep.
const COMPACTED = "compacted into the following summary";
// Durable's thresholds count a quarter of a token per character; this reply alone is enough to cross them.
const LONG_REPLY = `context ${"x".repeat(100_000)}`;

test("a compaction of the Executor's conversation keeps the Ticket's language", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    let answered = 0;
    const exec = recording((last) => {
      // Durable's summarizer sends the whole conversation as one `<conversation>` message and expects a plain summary.
      if (last.text.startsWith("<conversation>")) return say("the work so far");
      answered += 1;
      return answered === 1 ? say(LONG_REPLY) : call("report", { state: "ready", text: "done", evidence: "ok" });
    });
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot(
      // A window below the compaction reserve puts the blocking threshold at the conversation's first token, which is
      // the floor Durable resolves for a window too small to hold it (harness-settings.ts, docs/environments.md).
      { main: mainThatAnswersInText(), exec: exec.model, builtin, env: workDirEnv, telemetry, messengerless: true, execContextWindow: 40_000 },
      async ({ core }) => {
        await core.receive(consoleTrigger("k1", KOREAN_REQUEST));
        await telemetry.waitEnded("pivot.ticket");
      },
    );
    const folded = exec.requests.filter((request) => userTextsOf(request).some((text) => text.includes(COMPACTED)));
    assert.ok(folded.length > 0, "the Executor's conversation was compacted");
    for (const request of folded) {
      assert.equal(countOf(promptOf(request), KOREAN_LINE), 1, "the language is still there after the compaction");
      assert.ok(!userTextsOf(request).some((text) => text.startsWith("write hello.txt containing hi")), "and the folded messages are gone");
    }
  });
});

// A restart reads the conversation back from durable state: the prompt it finds is the one the Ticket was made with, so
// Recovery and a resumed period need nothing re-sent.
test("a restart keeps the Ticket's language for the next message", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const storage = shield(new MemoryStorage());
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const telemetry = observedTelemetry();
    const exec = recording((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "idle", text: "waiting on you" })));
    const first = await startPivot({ main: mainThatAnswersInText(), exec: exec.model, builtin, env: workDirEnv, telemetry, messengerless: true, storage });
    let ticketId = "";
    try {
      await first.core.receive(consoleTrigger("k1", KOREAN_REQUEST));
      await exec.model.whenCalls(1);
      ticketId = (await first.core.read({ kind: "tickets" })).items[0]?.ticketId ?? "";
    } finally {
      await first.stop();
    }

    const later = observedTelemetry();
    const resumedExec = recording((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "ok" })));
    const second = await startPivot({ main: mainThatAnswersInText(), exec: resumedExec.model, builtin, env: workDirEnv, telemetry: later, messengerless: true, storage });
    const FOLLOW_UP = "please also run the full test suite";
    try {
      await second.core.receive(consoleTrigger("k2", FOLLOW_UP), { deliverTo: ticketId });
      await resumedExec.model.whenCalls(1);
      // The settings file names no `input.mode`, so the follow-up queues: it waits for the resumed run and starts the one
      // after it.
      await resumedExec.model.whenCalls(2);
    } finally {
      await second.stop();
    }
    const request = resumedExec.requests.find((each) => userTextsOf(each).some((text) => text.includes(FOLLOW_UP)));
    assert.ok(request, "the follow-up arrived, in the run it started");
    assert.equal(countOf(promptOf(request), KOREAN_LINE), 1, "the language came back from durable state");
    assert.ok(userTextsOf(request).some((text) => text.includes(FOLLOW_UP)), "the follow-up arrived");
    for (const text of userTextsOf(request)) assert.ok(!text.includes(LINE_MARK), "with no line riding on it");
  });
});

// A conversation Executor of the test's own, so a Ticket can be retried from one onto another: each gets its own
// conversation, and the core writes the Ticket's language into that conversation's instructions (ticket-task.ts
// `agentChangeFor`, place.ts `instructionsOf`).
function conversationExecutor(name: string): ExecutorExtension {
  // The run keeps going after `start` returns, as a real Executor's does: awaiting its outcome here would hold the phase.
  const submit = async (conversation: { submit: (input: ExecutorInput, key: string, options?: { whenBusy?: "steer" | "followUp" }) => Promise<{ readonly outcome: Promise<unknown> }> }, input: ExecutorInput, key: string) => {
    const run = await conversation.submit(input, key, { whenBusy: "steer" });
    void run.outcome;
  };
  return {
    kind: "executor",
    name,
    description: `Executor ${name} for the language test.`,
    agentProfile: () => ({ extensions: [], prompt: "Do the work, then report ready.", workDir: "/tmp/pivot-language-test" }),
    async start(assignment, context) {
      assert.ok(context.conversation, `${name} gets a conversation`);
      await submit(context.conversation, assignment.brief, `assign:${assignment.number}`);
    },
    async deliver(_ticketId, input, context, delivery) {
      assert.ok(context.conversation, `${name} keeps its conversation`);
      await submit(context.conversation, input, `deliver:${delivery.key}`);
    },
    async stop() {},
  };
}

test("a retry on another Executor writes the Ticket's language into that Executor's new conversation", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  let answered = 0;
  // The first period fails so the Ticket can be retried; the second one reports ready.
  const exec = recording((last) =>
    last.role === "toolResult" ? say("done") : answered++ === 0 ? call("report", { state: "failed", text: "could not do it" }) : call("report", { state: "ready", text: "done", evidence: "ok" }),
  );
  await withPivot(
    {
      main: mainThatAnswersInText(),
      exec: exec.model,
      executors: { alpha: conversationExecutor("alpha"), beta: conversationExecutor("beta") },
      defaultExecutor: "alpha",
      telemetry,
      messengerless: true,
    },
    async ({ core }) => {
      await core.receive(consoleTrigger("k1", KOREAN_REQUEST));
      await exec.model.whenCalls(1);
      const ticketId = (await core.read({ kind: "tickets" })).items[0]?.ticketId ?? "";
      await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.status === "failed", "the first period to report failed");
      assert.deepEqual(await core.retry({ ticketId, executor: "beta" }), { result: "retried", ticketId, assignment: 2 });
      await exec.model.whenCalls(2);
      const request = exec.requests[1];
      assert.ok(request, "the second Executor's conversation was asked");
      const prompt = promptOf(request);
      assert.equal(countOf(prompt, KOREAN_LINE), 1, "the new conversation names the Ticket's language, once");
      assert.ok(prompt.includes("Your Ticket's work directory is"), prompt.slice(0, 200));
      for (const text of userTextsOf(request)) assert.ok(!text.includes(LINE_MARK), "the Assignment carries no line");
    },
  );
});
