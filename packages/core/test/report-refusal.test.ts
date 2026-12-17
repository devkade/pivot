// A refused Report call costs a model turn, so each refusal names the shape or the wait it needs, the tool result says
// when the next progress report is allowed, an identical Report is cheap and clear, and section refusals name the field
// that is missing. Issue #703.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CoreError } from "../src/errors.ts";
import { readPrompt } from "../src/prompt-files.ts";
import { createCoreExtensions } from "../src/tools.ts";
import { PROGRESS_MIN_INTERVAL_MS } from "../src/progress-rate.ts";
import { call, observedTelemetry, quiesce, say, scripted, SOURCE, whenAssigned, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const INTERVAL = PROGRESS_MIN_INTERVAL_MS;

type ReportTool = {
  name: string;
  parameters: { properties?: Record<string, { description?: string }> };
  prepareArguments?: (value: unknown) => unknown;
};
const reportTool = (createCoreExtensions(() => { throw new Error("preparation must not read runtime state"); }, {} as never).executor as unknown as { tools: ReportTool[] }).tools.find((tool) => tool.name === "report")!;
const progressTool = (createCoreExtensions(() => { throw new Error("preparation must not read runtime state"); }, {} as never).executor as unknown as { tools: ReportTool[] }).tools.find((tool) => tool.name === "progress")!;

const refusal = (error: unknown): string => {
  assert.ok(error instanceof CoreError, `expected a CoreError, got ${String(error)}`);
  assert.equal(error.code, "invalid_input");
  return error.message;
};

const evidence = "tests 2 pass 2 fail 0";
const table = "| 확인 | 결과 |\n| --- | --- |\n| 단위 | 2 통과 |";
const validBody = [
  { title: "확인한 것", summary: "단위 테스트 두 개가 통과했습니다.", visuals: [{ kind: "markdown", text: table }, { kind: "changed", lines: ["+ a.ts"], files: ["a.ts"] }] },
  {
    title: "검증",
    summary: "테스트 명령이 무엇을 출력했는지 이 블록이 보여 줍니다.",
    visuals: [{ kind: "commands", items: [{ command: "node --test", output: ["pass 2"] }] }],
    proof: { kind: "markdown", text: "record: pass 2" },
  },
  {
    title: "다음",
    summary: "다음 단계로 갈지 정하는 선택지가 둘 있습니다.",
    visuals: [{ kind: "next", question: "Ship it?", options: [{ key: "a", label: "Ship", result: "merges" }, { key: "b", label: "Hold", result: "waits" }] }],
  },
];
const wrongBody = [{ title: "확인한 것", summary: "단위 테스트 두 개가 통과했습니다.", step: "run tests", visuals: [{ kind: "changed", lines: ["+ a.ts"], files: ["a.ts"] }] }];

// Every tool result the Ticket's Executor conversation recorded, oldest first.
async function toolResults(core: { entries(query: { conversation: { ticketId: string }; limit?: number }): Promise<{ items: readonly { kind: string; tool?: string; text: string; isError?: boolean }[] }> }, ticketId: string) {
  const page = await core.entries({ conversation: { ticketId }, limit: 200 });
  return page.items.filter((entry) => entry.kind === "tool_result" && (entry.tool === "report" || entry.tool === "progress")).reverse();
}

interface Step {
  readonly advance?: number;
  readonly name: "report" | "progress";
  readonly args: Record<string, unknown>;
  readonly say?: string;
}

// One scripted Executor run on the built-in Executor with the sections/1 contract, on a controllable clock.
async function scriptedRun(title: string, steps: readonly Step[], options: { readonly clock?: { t: number } } = {}) {
  const clock = options.clock ?? { t: 1_700_000_000_000 };
  let index = 0;
  const exec = scripted((): AssistantMessage => {
    const step = steps[index++];
    if (step === undefined) return say("finished");
    if (step.advance !== undefined) clock.t += step.advance;
    return step.say === undefined ? call(step.name, step.args as never) : say(step.say);
  });
  const telemetry = observedTelemetry();
  const results = await withPivot({
    main: scripted(() => say("ok")),
    exec,
    builtin: { agentHome: "/tmp/pivot-refusal-home", workRoot: "/tmp/pivot-refusal-work", reportContract: "sections/1" },
    telemetry,
    now: () => clock.t,
  }, async (pivot) => {
    const trigger = await pivot.messenger.emit({ text: title, addressed: false });
    const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: title });
    await whenAssigned(pivot, telemetry, ticketId);
    const deadline = Date.now() + 15_000;
    for (;;) {
      if ((await toolResults(pivot.core, ticketId)).length >= steps.length) break;
      if (Date.now() > deadline) throw new Error(`${title}: expected ${steps.length} tool results`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await quiesce(pivot, pivot.messenger);
    return toolResults(pivot.core, ticketId);
  });
  return { clock, results, exec };
}

test("the report and progress tool descriptions advertise the shapes and the interval before the first failure", () => {
  const report = readPrompt("tools/report.md");
  const progress = readPrompt("tools/progress.md");
  const bodyDescription = reportTool.parameters.properties?.body?.description ?? "";
  for (const text of [bodyDescription, report]) {
    assert.match(text, /\{kind:"markdown", text\}/, "the markdown block keys are advertised");
    assert.match(text, /\{kind:"changed", lines, files\}/, "the changed block keys are advertised");
    assert.match(text, /\{kind:"commands", items:\[\{command, output\}\]\}/, "the commands block keys are advertised");
    assert.match(text, /\{kind:"next", question, options:\[\{key, label, result, recommended\?\}\]\}/, "the next block keys are advertised");
    assert.match(text, /visualEvidence:"unavailable"/, "the honest unavailable visual is advertised before the first call");
    assert.match(text, /first visual is meaningful evidence|first section holds/, "the first-section visual rule is advertised");
  }
  assert.match(bodyDescription, /title, summary, visuals\?:\[block\], proof\?:block/, "the section keys are advertised on the tool");
  assert.match(report, /\{title, summary, visuals\?, proof\?\}/, "the section keys are advertised in the prompt");
  assert.doesNotMatch(report, /completion\/1/, "the retired completion contract is no longer advertised");
  assert.match(reportTool.parameters.properties?.text?.description ?? "", /required on every Report/, "text is named required before the call");
  assert.match(progress, /next progress allowed in N s/, "the progress prompt tells the model the result carries the interval");
});

test("a schema refusal returns the offending field with the allowed shapes, not just the field", () => {
  assert.throws(
    () => reportTool.prepareArguments?.({ state: "progress", text: "results", evidence, body: [{ kind: "markdown", text: "Prose." }] }),
    (error: unknown) => {
      const message = refusal(error);
      assert.match(message, /body is a list of sections, not blocks/);
      assert.match(message, /allowed blocks: \{kind:"markdown", text\} \| \{kind:"markdown", text, visualEvidence:"unavailable"\} \| \{kind:"picture", picture\} \| \{kind:"changed", lines, files\} \| \{kind:"commands", items:\[\{command, output\}\]\} \| \{kind:"next", question, options:\[\{key, label, result, recommended\?\}\]\}/);
      return true;
    },
  );
  assert.throws(
    () => reportTool.prepareArguments?.({ state: "progress", body: validBody }),
    (error: unknown) => {
      const message = refusal(error);
      assert.match(message, /text missing/);
      assert.match(message, /report fields: state, text, evidence, body, parts, picture, question, context, work, interview, blocking, withdraw; state and text are required on every Report/);
      return true;
    },
  );
  assert.throws(
    () => reportTool.prepareArguments?.({ state: "progress", text: "results", evidence, completion: { version: "completion/1" } }),
    (error: unknown) => {
      const message = refusal(error);
      assert.match(message, /completion\/1 is no longer accepted; a ready, failed or dropped Report is its text and a body of sections/);
      assert.match(message, /first section holding a visual/);
      return true;
    },
  );
  assert.throws(
    () => progressTool.prepareArguments?.({ evidence: "observed" }),
    (error: unknown) => {
      const message = refusal(error);
      assert.match(message, /text missing/);
      assert.match(message, /progress fields: text \(required/);
      return true;
    },
  );
  const valid = { state: "progress", text: "results", evidence, body: validBody };
  assert.equal(reportTool.prepareArguments?.(valid), valid, "a valid body is passed through to the harness unchanged");
});

test("a scripted model recovers from a body refusal and never sends a second wrong body", OPTIONS, async () => {
  const { results } = await scriptedRun("body recovery", [
    { name: "report", args: { state: "progress", text: "The pull request is open and CI is running.", evidence, body: wrongBody } },
    { advance: INTERVAL, name: "report", args: { state: "progress", text: "The pull request is open and CI is running.", evidence, body: validBody } },
  ]);
  assert.equal(results.length, 2);
  assert.equal(results[0]!.isError, true);
  assert.match(results[0]!.text, /body\.0\.step unknown field/);
  assert.match(results[0]!.text, /allowed blocks: \{kind:"markdown", text\}.*\{kind:"changed", lines, files\}/);
  assert.ok(results[1]!.text.startsWith("report accepted"), results[1]!.text);
});

test("the tool result names the next allowed progress time, the interval refusal records nothing, and an identical Report is clear", OPTIONS, async () => {
  const batch = "Scope narrowed to the stored reader only; regression tests cover it.";
  const { results } = await scriptedRun("progress cadence", [
    { name: "progress", args: { text: "Found a compatibility risk in the old reader; the stored path stays.", evidence } },
    { advance: 30_000, name: "progress", args: { text: "A finding that lands inside the three-minute interval.", evidence } },
    { advance: 30_000, name: "report", args: { state: "progress", text: "Explicit progress report inside the interval.", evidence } },
    { advance: 30_000, name: "report", args: { state: "idle", text: "Idle is not limited by the interval." } },
    { advance: 1_000, name: "report", args: { state: "progress", text: "Still inside the interval after the idle report.", evidence } },
    { advance: 89_000, name: "progress", args: { text: batch, evidence } },
    { advance: 1_000, name: "report", args: { state: "progress", text: batch, evidence } },
  ]);
  assert.equal(results.length, 7);
  assert.match(results[0]!.text, /^progress report relayed to Main; next progress allowed in 180 s\./, "an accepted progress names its whole interval");
  assert.match(results[1]!.text, /^invalid_input: progress refused: 150 seconds remain in this Ticket's three-minute interval; nothing was recorded and nothing was relayed\./);
  assert.match(results[2]!.text, /^invalid_input: progress refused: 120 seconds remain/);
  assert.equal(results[2]!.isError, true);
  assert.match(results[3]!.text, /^report accepted; the ticket is open; status idle/, "idle bypasses the interval and carries no progress window");
  assert.match(results[4]!.text, /^invalid_input: progress refused: 89 seconds remain/);
  assert.match(results[5]!.text, /^progress report relayed to Main; next progress allowed in 180 s\./);
  assert.equal(results[6]!.isError, undefined, "an identical Report is not an error");
  assert.match(results[6]!.text, /^report ignored; identical to the last accepted Report; nothing was recorded or relayed; do not send it again; the ticket is open; next progress allowed in 179 s; status attention|^report ignored; identical to the last accepted Report; nothing was recorded or relayed; do not send it again; the ticket is open; next progress allowed in 179 s; status /);
});

test("a progress report inside the interval is judged identical before it is refused", OPTIONS, async () => {
  const batch = "The pull request is open and CI is passing; waiting on review.";
  const { results } = await scriptedRun("identical inside interval", [
    { name: "progress", args: { text: batch, evidence } },
    { advance: 1_000, name: "report", args: { state: "progress", text: batch, evidence } },
    { advance: 1_000, name: "progress", args: { text: batch, evidence } },
  ]);
  assert.match(results[1]!.text, /^report ignored; identical to the last accepted Report; nothing was recorded or relayed; do not send it again; the ticket is open; next progress allowed in 179 s/);
  assert.match(results[2]!.text, /^progress report ignored: identical to the last progress report; nothing was recorded or relayed; do not send it again; next progress allowed in 178 s/);
});

test("section refusals name exactly the field or shape that is missing, and the valid Report is still accepted", OPTIONS, async () => {
  const visual = { kind: "picture", picture: { type: "code", lines: ["body=true"] } };
  const ready = { state: "ready", text: "보고 내용을 이제 바로 읽을 수 있습니다." };
  const { results } = await scriptedRun("section refusals", [
    { name: "report", args: { ...ready } },
    { name: "report", args: { ...ready, body: [{ kind: "markdown", text: "Prose." }] } },
    { name: "report", args: { ...ready, body: [{ title: "남은 것", summary: "추가 승인 없이 다음 단계로 갈 수 있습니다." }] } },
    { name: "report", args: { ...ready, body: [{ title: "확인한 것", summary: "", visuals: [visual] }] } },
    { name: "report", args: { ...ready, body: [{ title: "확인한 것", summary: "본문이 실제로 도착했음을 이 그림이 보여 줍니다." }] } },
    { name: "report", args: { ...ready, body: [{ title: "확인한 것", summary: "본문이 실제로 도착했음을 이 그림이 보여 줍니다.", visuals: [visual] }] } },
  ]);
  assert.equal(results.length, 6);
  assert.match(results[0]!.text, /needs body, a list of sections: body:\[\{title, summary, visuals\?:\[block\], proof\?:block\}\]/);
  assert.match(results[0]!.text, /The first section holds a visual/);
  assert.match(results[1]!.text, /body is a list of sections, not blocks/);
  assert.match(results[2]!.text, /body\.0\.visuals is required and must lead with meaningful visual evidence/);
  assert.match(results[3]!.text, /body\.0\.summary/, "an empty summary names its field");
  assert.match(results[4]!.text, /body\.0\.visuals is required and must lead with meaningful visual evidence/);
  assert.match(results[4]!.text, /visualEvidence:"unavailable"/);
  assert.ok(results[5]!.text.startsWith("report accepted"), results[5]!.text);
});

test("a failed Report with an explicit unavailable first visual is accepted without fabricating a picture", OPTIONS, async () => {
  const body = [{
    title: "실패와 복구",
    summary: "개발 서버가 화면을 그리기 전에 종료 코드 1로 끝났고 브라우저를 실행할 수 없어 캡처가 없습니다.",
    visuals: [{ kind: "markdown", text: "실패가 화면이 그려지기 전에 났고 브라우저를 실행할 수 없어 캡처할 시각 자료가 없습니다.", visualEvidence: "unavailable" }],
  }];
  const { results } = await scriptedRun("failed unavailable", [
    { name: "report", args: { state: "failed", text: "개발 서버가 뜨지 않아 실패로 보고합니다.", body } },
  ]);
  assert.equal(results.length, 1);
  assert.ok(results[0]!.text.startsWith("report accepted"), results[0]!.text);
});
