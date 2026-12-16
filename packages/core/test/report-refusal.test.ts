// A refused Report call costs a model turn, so each refusal names the shape or the wait it needs, the tool result says
// when the next progress report is allowed, an identical Report is cheap and clear, and completion/1 refusals name the
// field that is missing. Issue #703.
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
const validBody = [
  { kind: "markdown", text: "Prose follows the lead." },
  { kind: "changed", lines: ["+ a.ts"], files: ["a.ts"] },
  { kind: "commands", items: [{ command: "node --test", output: ["pass 2"] }] },
  { kind: "next", question: "Ship it?", options: [{ key: "a", label: "Ship", result: "merges" }, { key: "b", label: "Hold", result: "waits" }] },
];
const wrongBody = [{ kind: "changed", step: "run tests", lines: ["+ a.ts"], files: ["a.ts"] }];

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

// One scripted Executor run on the built-in Executor with the completion/1 contract, on a controllable clock.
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
    builtin: { agentHome: "/tmp/pivot-refusal-home", workRoot: "/tmp/pivot-refusal-work", reportContract: "completion/1" },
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
  const completionDescription = reportTool.parameters.properties?.completion?.description ?? "";
  for (const text of [bodyDescription, report]) {
    assert.match(text, /\{kind:"markdown", text\}/, "the markdown block keys are advertised");
    assert.match(text, /\{kind:"changed", lines, files\}/, "the changed block keys are advertised");
    assert.match(text, /\{kind:"commands", items:\[\{command, output\}\]\}/, "the commands block keys are advertised");
    assert.match(text, /\{kind:"next", question, options:\[\{key, label, result, recommended\?\}\]\}/, "the next block keys are advertised");
  }
  for (const text of [completionDescription, report]) {
    assert.match(text, /version:"completion\/1"/, "the completion version is advertised");
    assert.match(text, /observations:\[\{claim, source, output\}\]/, "the observation keys are advertised");
    assert.match(text, /preview\?:\{before, after, mode:"observed"\|"proposed"\}/, "the preview keys are advertised");
    assert.match(text, /steps\?:\[\{step, branch, scope, dependsOn, doneWhen\}\]/, "the plan row keys are advertised");
  }
  for (const text of [bodyDescription, report]) {
    assert.match(text, /visualEvidence:"unavailable"/, "the honest unavailable lead is advertised before the first call");
    assert.match(text, /body\[0\]/, "the first-block lead rule is advertised");
  }
  assert.match(reportTool.parameters.properties?.text?.description ?? "", /required on every Report/, "text is named required before the call");
  assert.match(progress, /next progress allowed in N s/, "the progress prompt tells the model the result carries the interval");
});

test("a schema refusal returns the offending field with the allowed shapes, not just the field", () => {
  assert.throws(
    () => reportTool.prepareArguments?.({ state: "progress", text: "results", evidence, body: wrongBody }),
    (error: unknown) => {
      const message = refusal(error);
      assert.match(message, /body\.0\.step unknown field/);
      assert.match(message, /allowed body blocks: \{kind:"markdown", text\} \| \{kind:"markdown", text, visualEvidence:"unavailable"\} \| \{kind:"picture", picture\} \| \{kind:"changed", lines, files\} \| \{kind:"commands", items:\[\{command, output\}\]\} \| \{kind:"next", question, options:\[\{key, label, result, recommended\?\}\]\}/);
      return true;
    },
  );
  assert.throws(
    () => reportTool.prepareArguments?.({ state: "progress", body: [{ kind: "markdown", text: "body without text" }] }),
    (error: unknown) => {
      const message = refusal(error);
      assert.match(message, /text missing/);
      assert.match(message, /report fields: state, text, evidence, body, parts, picture, question, context, completion, work, interview, blocking, withdraw; state and text are required on every Report/);
      return true;
    },
  );
  assert.throws(
    () => reportTool.prepareArguments?.({ state: "progress", text: "results", evidence, completion: { version: "completion/1", kind: "implementation", issue: "x", cause: "y", limits: "z", decision: "d", observations: [{ claim: "c", source: "s" }] } }),
    (error: unknown) => {
      const message = refusal(error);
      assert.match(message, /completion\.observations\.0\.output missing/);
      assert.match(message, /completion is \{version:"completion\/1"/);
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
  assert.match(results[0]!.text, /allowed body blocks: \{kind:"markdown", text\}.*\{kind:"changed", lines, files\}/);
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

const completion = {
  version: "completion/1", kind: "implementation", issue: "보고 원문이 전달되지 않았습니다.", cause: "카드에 요약만 들어갔습니다.",
  observations: [{ claim: "전체 본문이 한 번 도착했습니다.", source: "messenger.sent", output: "messages=1, body=true" }],
  preview: { before: "본문 누락", after: "본문 전체 표시", mode: "observed" },
  decision: "추가 승인은 필요하지 않습니다.", limits: "실제 채널 발송은 검증하지 않았습니다.",
} as const;

test("completion/1 refusals name exactly the field or shape that is missing, and the valid Report is still accepted", OPTIONS, async () => {
  const visual = [{ kind: "picture", picture: { type: "code", lines: ["body=true"] } }] as const;
  const { results } = await scriptedRun("completion refusals", [
    { name: "report", args: { state: "ready", text: "보고 내용을 이제 바로 읽을 수 있습니다." } },
    { name: "report", args: { state: "ready", text: "보고 내용을 이제 바로 읽을 수 있습니다.", completion: { ...completion, observations: [{ claim: "전체 본문이 한 번 도착했습니다.", source: "messenger.sent" }] } } },
    { name: "report", args: { state: "ready", text: "보고 내용을 이제 바로 읽을 수 있습니다.", completion: { ...completion, preview: undefined } } },
    { name: "report", args: { state: "ready", text: "보고 내용을 이제 바로 읽을 수 있습니다.", completion: { ...completion, kind: "design", preview: { ...completion.preview, mode: "proposed" } } } },
    { name: "report", args: { state: "ready", text: "보고 내용을 이제 바로 읽을 수 있습니다.", completion } },
    { name: "report", args: { state: "ready", text: "보고 내용을 이제 바로 읽을 수 있습니다.", completion, body: visual } },
  ]);
  assert.equal(results.length, 6);
  assert.match(results[0]!.text, /completion\/1 required on ready, failed and dropped; send completion: \{version:"completion\/1", kind:"implementation"\|"design"/);
  assert.match(results[1]!.text, /completion\.observations\.0\.output missing/);
  assert.match(results[1]!.text, /observations:\[\{claim, source, output\}\]/);
  assert.match(results[2]!.text, /completion\.preview is missing for kind implementation: send preview:\{before, after, mode:"observed"\}/);
  assert.match(results[3]!.text, /completion\.kind design needs completion\.options:\[\{key, label, result, pros, cons, recommended\?\}\] and completion\.steps:\[\{step, branch, scope, dependsOn, doneWhen\}\]/);
  assert.match(results[4]!.text, /body is required and must lead with meaningful visual evidence/);
  assert.match(results[4]!.text, /visualEvidence:"unavailable"/);
  assert.ok(results[5]!.text.startsWith("report accepted"), results[5]!.text);
});

test("a failed completion with explicit unavailable evidence is accepted without fabricating a picture", OPTIONS, async () => {
  const failed = {
    version: "completion/1", kind: "failed", issue: "개발 서버가 시작하지 않았습니다.", cause: "포트가 이미 사용 중이었습니다.",
    observations: [{ claim: "개발 서버가 종료 코드 1로 끝났습니다.", source: "pnpm dev", output: "EADDRINUSE: port 5173" }],
    decision: "사용 중인 프로세스를 정리한 뒤 다시 실행합니다.", limits: "수정 후 재실행은 하지 않았습니다.",
  } as const;
  const body = [{ kind: "markdown", text: "실패가 화면이 그려지기 전에 났고 브라우저를 실행할 수 없어 캡처할 시각 자료가 없습니다.", visualEvidence: "unavailable" }];
  const { results } = await scriptedRun("failed unavailable", [
    { name: "report", args: { state: "failed", text: "개발 서버가 뜨지 않아 실패로 보고합니다.", completion: failed, body } },
  ]);
  assert.equal(results.length, 1);
  assert.ok(results[0]!.text.startsWith("report accepted"), results[0]!.text);
});
