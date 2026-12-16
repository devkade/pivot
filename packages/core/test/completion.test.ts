import assert from "node:assert/strict";
import { test } from "node:test";
import type { Report, ReportCompletion } from "@pivot/extension-api";
import { plainEmphasis } from "@pivot/extension-api/render";
import { checkCompletion, completionBlocks } from "../src/completion.ts";
import { reportText } from "../src/report-presentation.ts";
import { call, say, scripted, SOURCE, withPivot, withTimeout } from "./kit.ts";

const completion = {
  version: "completion/1", kind: "implementation", issue: "보고 원문이 전달되지 않습니다.", cause: "카드에 요약만 들어갔습니다.",
  observations: [{ claim: "전체 본문이 한 번 도착했습니다.", source: "messenger.sent", output: "messages=1, body=true" }],
  preview: { before: "본문 누락", after: "본문 전체 표시", mode: "observed" },
  decision: "추가 승인은 필요하지 않습니다.", limits: "실제 채널 발송은 검증하지 않았습니다.",
} as const satisfies ReportCompletion;
const draft = { state: "ready", text: "이제 보고 내용을 바로 읽을 수 있습니다.", completion, body: [{ kind: "picture", picture: { type: "code", lines: ["body=true"] } }] } as const;
const input = { ...draft, ticketId: "T1" };

test("completion rejects links, copied fields, empty comparisons and unsupported proof across both writers", () => {
  for (const text of ["설계서는 design.md에 있습니다.", "see report.md", "https://example.org/plan"]) assert.throws(() => checkCompletion({ ...input, text }), /inline/);
  for (const output of ["", "확인했습니다.", "verified", "https://example.org/proof", "테스트 통과"]) {
    assert.throws(() => checkCompletion({ ...input, completion: { ...completion, observations: [{ ...completion.observations[0], output }] } }), /output/);
  }
  assert.throws(() => checkCompletion({ ...input, completion: { ...completion, issue: completion.cause } }), /cause/);
  assert.throws(() => checkCompletion({ ...input, completion: { ...completion, preview: { ...completion.preview, after: completion.preview.before } } }), /visible difference/);
  assert.throws(() => checkCompletion({ ...input, state: "dropped" }), /needs ready/);
  assert.throws(() => checkCompletion({ ...input, completion: { ...completion, version: "completion/9" } } as unknown as Report), /version/);
  const { preview, ...base } = completion;
  assert.throws(() => checkCompletion({ ...input, completion: base }), /preview/);
  for (const kind of ["failed", "dropped", "operations", "research", "investigation"] as const) {
    const state = kind === "failed" || kind === "dropped" ? kind : "ready";
    const report = checkCompletion({ ...input, state, completion: { ...base, kind } });
    assert.match(report.evidence ?? "", /messages=1/);
  }
  assert.equal(checkCompletion({ state: "ready", ticketId: "old", text: "legacy" }).text, "legacy");
});

const blockText = (blocks: readonly { readonly kind: string; readonly text?: string }[]) => blocks.map(block => (block.kind === "markdown" ? block.text ?? "" : "")).join("\n");

test("Pivot emphasizes a structured Report's observations, limits and decision unless the writer marked them", () => {
  const korean = blockText(completionBlocks(completion, true));
  assert.match(korean, /\{\{ok:직접 확인\|\}\} \*\*전체 본문이 한 번 도착했습니다\.\*\*/);
  assert.match(korean, /\*\*\{\{attention:미검증\|검증 범위\}\}\*\* · 실제 채널 발송은 검증하지 않았습니다\./);
  assert.match(korean, /\*\*\{\{attention:결정 필요\|다음 판단\}\}\*\* · 추가 승인은 필요하지 않습니다\./);
  const english = blockText(completionBlocks(completion, false));
  assert.match(english, /\{\{ok:Observed\|\}\} \*\*전체 본문이 한 번 도착했습니다\.\*\*/);
  assert.match(english, /\*\*\{\{attention:Unverified\|Limits\}\}\*\* · /);
  assert.match(english, /\*\*\{\{attention:Decision\|Decision\}\}\*\* · /);
  // A field the writer already marked keeps the writer's own marker.
  const marked = {
    ...completion,
    observations: [{ ...completion.observations[0]!, claim: "전체 본문이 한 번 도착했습니다. {{직접 확인}}" }],
    limits: "{{미검증}} 실제 채널 발송은 검증하지 않았습니다.",
    decision: "{{결정 필요}} 추가 승인은 필요하지 않습니다.",
  };
  const own = blockText(completionBlocks(marked, true));
  assert.doesNotMatch(own, /\{\{ok:직접 확인\|\}\}/);
  assert.match(own, /\*\*검증 범위\*\* · \{\{미검증\}\} /);
  assert.match(own, /\*\*다음 판단\*\* · \{\{결정 필요\}\} /);
});

test("the relay text leads with the Report's status marker and reads as before without a catalog", () => {
  const input = { state: "ready", text: "이제 보고 내용을 바로 읽을 수 있습니다.", ticketId: "T1" } as const;
  const relay = reportText(input, [], null, true, []);
  assert.equal(relay, "{{ok:완료|}} 이제 보고 내용을 바로 읽을 수 있습니다.");
  assert.equal(plainEmphasis(relay), "이제 보고 내용을 바로 읽을 수 있습니다.");
  const english = reportText({ ...input, text: "The report can be read now." }, [], null, false, []);
  assert.equal(english, "{{ok:Done|}} The report can be read now.");
  assert.equal(plainEmphasis(english), "The report can be read now.");
  // A lead that already emphasizes its own state keeps the writer's marker.
  assert.equal(reportText({ ...input, text: "{{완료}} 보고를 바로 읽을 수 있습니다." }, [], null, true, []), "{{완료}} 보고를 바로 읽을 수 있습니다.");
  assert.equal(reportText({ ...input, state: "blocked", text: "결정이 필요합니다." }, [], null, true, []), "{{attention:확인 필요|}} 결정이 필요합니다.");
  // A leading block keeps the start of its line even when the status marker is generated above it.
  assert.equal(reportText({ ...input, text: "```ts\nconst ok = true;\n```" }, [], null, true, []), "{{ok:완료|}}\n```ts\nconst ok = true;\n```");
  assert.equal(reportText({ ...input, text: "- 첫 항목\n- 둘째 항목" }, [], null, true, []), "{{ok:완료|}}\n- 첫 항목\n- 둘째 항목");
  // Only the first visible content of the lead's first line replaces the generated status.
  assert.equal(reportText({ ...input, text: "설명 {{완료}} 보고" }, [], null, true, []), "{{ok:완료|}} 설명 {{완료}} 보고");
});

test("design requires a recommendation, trade-offs and an ordered plan", () => {
  const design = { ...completion, kind: "design", preview: { ...completion.preview, mode: "proposed" } } as const;
  assert.throws(() => checkCompletion({ ...input, completion: design }), /options/);
  const plan = { ...design, recommendation: "내용을 보존하는 두 번째 방식을 권합니다.", options: [
    { key: "a", label: "재작성", result: "직접 요약합니다", pros: "구현을 줄입니다", cons: "내용 누락 위험" },
    { key: "b", label: "참조", result: "저장값을 보냅니다", pros: "증거가 남습니다", cons: "검사가 필요합니다", recommended: true },
  ], steps: [{ step: "전달", branch: "feat/relay", scope: "tools.ts", dependsOn: "없음", doneWhen: "원문과 일치" }] };
  checkCompletion({ ...input, completion: plan });
  assert.match(JSON.stringify(completionBlocks(plan, true)), /선행 조건.*완료 기준.*feat\/relay/);
  assert.throws(() => checkCompletion({ ...input, completion: { ...plan, steps: [{ ...plan.steps[0]!, dependsOn: "1" }] } }), /earlier/);
});

test("the packaged tools keep prior work, decision and trade-offs on the same Console and messenger report", { timeout: 30000 }, async () => {
  const work = { branch: "feat/export", pullRequest: "#42", ci: "passed", merge: "open" };
  const context = { version: "question/1", goal: "Export the orders for accounting", progress: "Compared the two export formats", issue: "The spreadsheet drops leading zeros", evidence: "input 0012, displayed 12", recommendation: "Use JSON to keep the original order numbers" };
  const options = [
    { key: "json", label: "JSON", result: "Keep strings", pros: "Preserve zeros", cons: "Needs conversion", recommended: true },
    { key: "csv", label: "CSV", result: "Write rows", pros: "Direct import", cons: "May drop digits", recommended: false },
  ];
  const exec = scripted((_, n) => {
    if (n === 0) return call("progress", { text: "Found an order mismatch", work, evidence: "order count=20" });
    if (n === 1) return call("report", { state: "blocked", text: "Need a format", question: "How?" });
    if (n === 2) return call("report", { state: "blocked", text: "Choose the export format", context, interview: { questions: [{ text: "Which format?", options }] } });
    return say("");
  });
  const main = scripted(last => {
    const match = /reportRef=(\S+) threadKey=(\S+)/.exec(last.text);
    return match && last.role !== "toolResult" ? call("reply", { reportRef: match[1]!, threadKey: match[2]! }) : say("");
  });
  await withPivot({ main, exec, builtin: { agentHome: "/tmp/pivot-test-home", workRoot: "/tmp/pivot-work", reportContract: "completion/1" } }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "orders", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, title: "Order export", brief: "Private instructions" });
    await withTimeout(main.whenCalls(4), "decision relay");
    await probe.mainIdle();
    assert.match(exec.calls[2]!.text, /question\/1 context required/);
    assert.equal(messenger.sent.length, 2);
    const message = messenger.sent[1]!.text;
    const entry = await core.lookupReport({ ticketId, seq: 2 });
    assert.ok(entry.result === "found");
    const snapshot = JSON.stringify(entry.report);
    assert.ok(main.calls.some(c => c.text.includes(message)));
    assert.ok(!message.includes("Private instructions"));
    for (const s of ["Order export", "Found an order mismatch", "feat/export", "#42", "passed", context.issue, context.evidence, context.recommendation, "Preserve zeros", "May drop digits"]) {
      assert.ok(snapshot.includes(s) && message.includes(s), s);
    }
  });
});

test("built-in report tool rejects a bare result, then delivers the exact body once across a retry", { timeout: 30000 }, async () => {
  const exec = scripted((_, n) => n === 0 ? call("report", { state: "ready", text: "see report.md" }) : n === 1 ? call("report", draft) : say(""));
  let threadKey = "", reportRef = "";
  const main = scripted((last, n) => {
    if (n === 0) {
      const match = /reportRef=(\S+) threadKey=(\S+)/.exec(last.text);
      reportRef = match?.[1] ?? "";
      threadKey = match?.[2] ?? "";
      return call("reply", { threadKey, text: "just a summary" });
    }
    return n < 3 ? call("reply", { threadKey, reportRef }) : say("");
  });
  await withPivot({ main, exec, builtin: { agentHome: "/tmp/pivot-test-home", workRoot: "/tmp/pivot-work", reportContract: "completion/1" } }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "report", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "보고 전달" });
    await withTimeout(main.whenCalls(4), "replayed delivery");
    await probe.mainIdle();
    assert.match(exec.calls[1]!.text, /completion\/1 required/);
    assert.match(main.calls[1]!.text, /relay the accepted Report/);
    assert.equal(messenger.sent.length, 1);
    const sent = messenger.sent[0]!.text;
    assert.ok(main.calls[0]!.text.includes(sent));
    assert.match(sent, /본문 누락[\s\S]*본문 전체 표시[\s\S]*messages=1, body=true/);
    const entry = await core.lookupReport({ ticketId, seq: 1 });
    assert.ok(entry.result === "found" && JSON.stringify(entry.report.surface).includes("본문 전체 표시"));
  });
});
