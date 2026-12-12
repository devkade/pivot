import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Report } from "@pivot/extension-api";
import { makeAssignment } from "@pivot/extension-api/testing";
import { makeBuiltinAdapter } from "./builtin-adapter.ts";
import { assignmentInput } from "../src/builtin-executor.ts";
import { SELF_CHECK_TEXT } from "../src/builtin-self-check.ts";
import { languageName, languageOf } from "../src/language.ts";
import { reportLanguageText } from "../src/messages.ts";
import { call, consoleTrigger, mainThatAnswersInText, observedTelemetry, say, scripted, withPivot, workDirEnv } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

// What the Executor writes is what a person reads: the language is read off the message the person wrote, because the
// brief beside it is Main's text and may be in another one. A Korean request used to be answered in English.
const KOREAN_REQUEST = "왜 보고서가 계속 영어로 오는데, 이 부분 좀 고쳐줘";
const KOREAN_LINE = "Report language: Korean (ko).";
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

test("the line names the language in English and keeps code, paths and commands as they are", () => {
  assert.equal(
    reportLanguageText("ko"),
    "Report language: Korean (ko). Write what the person reads from you (a Report's text, its evidence, its questions and its progress notes) in Korean, and keep code, identifiers, commands, paths, quoted text and raw command output as they are.",
  );
  // A tag the name table does not know is still named, as the tag it is: only this table would be guessing.
  assert.ok(
    reportLanguageText("cs").startsWith("Report language: cs (a BCP 47 language tag). Write what the person reads from you"),
    reportLanguageText("cs"),
  );
  assert.ok(reportLanguageText("cs").includes("progress notes) in that language, and keep code"), reportLanguageText("cs"));
  assert.equal(languageName("ja"), "Japanese");
  assert.equal(languageName("cs"), "cs");
});

test("an Assignment with no known language is the text it always was, byte for byte", () => {
  const assignment = makeAssignment({ brief: "do the work" });
  assert.equal(assignmentInput(assignment, false), `do the work\n\n${SELF_CHECK_TEXT}`);
});

test("an Assignment for a Korean Ticket names the language after the brief, which stays first", () => {
  const text = assignmentInput(makeAssignment({ brief: "Fix the report language." }), false, "ko");
  assert.ok(typeof text === "string");
  assert.ok(text.startsWith(`Fix the report language.\n\n${KOREAN_LINE}`), text.slice(0, 200));
  assert.ok(text.endsWith(`\n\n${SELF_CHECK_TEXT}`), "the self-check's own text stays last");
});

// A scripted model (and an Executor of its own) reads the first line of the Assignment for the task: a Korean e2e fixture
// matches `/^Write (\S+) containing (\S+)/` on it, and the first version of this change broke every one of those suites by
// putting the language first.
test("the brief's first line is untouched, so a reader that matches it from the start still finds it", () => {
  const text = assignmentInput(makeAssignment({ brief: "Write hello.txt containing hi" }), false, "en");
  assert.ok(typeof text === "string");
  assert.match(text, /^Write hello\.txt containing hi/);
});

test("a follow-up to a Korean Ticket carries the language line too", async () => {
  const adapter = makeBuiltinAdapter();
  const reports: Report[] = [];
  const base = adapter.contextFor({ async report(report) { reports.push(report); }, async progress() { return "relayed" as const; } }, "t1", "ko");
  adapter.driver.script("t1", [{ state: "idle", text: "noted" }]);
  await adapter.extension.deliver("t1", "also check the tests", base, { key: "k1" });
  await adapter.driver.settle();
  const [submission] = adapter.conversationFor("t1").submissions;
  assert.equal(submission?.submissionKey, "deliver:k1");
  assert.ok(typeof submission?.input === "string");
  assert.ok(submission.input.startsWith("also check the tests"), submission.input.slice(0, 120));
  assert.ok(submission?.input.includes(KOREAN_LINE), submission?.input);
  assert.deepEqual(reports.map((report) => report.text), ["noted"]);
});

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-language-"));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The built-in Executor's conversation is where a Ticket's language actually lands: the first input the model reads is the
// Assignment, so its first line is what settles which language the Report comes back in.
async function firstExecutorInput(config: { readonly request: string; readonly reportLanguage?: string }): Promise<string> {
  let first = "";
  await inTempDir(async (dir) => {
    const telemetry = observedTelemetry();
    const exec = scripted((last) =>
      last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "nothing to run" }),
    );
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    await withPivot(
      {
        main: mainThatAnswersInText(),
        exec,
        builtin,
        env: workDirEnv,
        telemetry,
        messengerless: true,
        ...(config.reportLanguage === undefined ? {} : { reportLanguage: config.reportLanguage }),
      },
      async ({ core }) => {
        await core.receive(consoleTrigger("k1", config.request));
        await telemetry.waitEnded("pivot.ticket");
        first = exec.calls[0]?.text ?? "";
      },
    );
  });
  return first;
}

test("a Ticket opened from a Korean request tells its Executor to report in Korean", OPTIONS, async () => {
  const first = await firstExecutorInput({ request: KOREAN_REQUEST });
  assert.ok(first.includes(KOREAN_LINE), first.slice(0, 300));
});

test("an English request names English, so the line is there for every Ticket", OPTIONS, async () => {
  const first = await firstExecutorInput({ request: "Please make reports come in the right language." });
  assert.ok(first.includes("Report language: English (en)."), first.slice(0, 300));
});

test("the instance's reportLanguage outranks what the request says", OPTIONS, async () => {
  const first = await firstExecutorInput({ request: KOREAN_REQUEST, reportLanguage: "en" });
  assert.ok(first.includes("Report language: English (en)."), first.slice(0, 300));
  assert.ok(!first.includes("Korean"), first.slice(0, 300));
});
