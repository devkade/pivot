// The section Report contract end to end: a built-in Executor's ready Report is its text and a body of sections, the
// tool refuses a bare result and an anonymous block body with the shape named, and the accepted sections reach Main and
// the Console once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { plainEmphasis } from "@pivot/extension-api/render";
import { reportText } from "../src/report-presentation.ts";
import { call, say, scripted, SOURCE, withPivot, withTimeout } from "./kit.ts";

const section = {
  title: "본문 전달",
  summary: "이 표는 보고 원문이 한 번에 전달되었음을 보여 줍니다.",
  visuals: [{ kind: "markdown" as const, text: "| 확인 | 결과 |\n| --- | --- |\n| 원문 | 한 번 도착 |" }],
};
const draft = { state: "ready", text: "이제 보고 내용을 바로 읽을 수 있습니다.", body: [section] } as const;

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

test("built-in report tool refuses a bare result and an anonymous block body, then delivers the sections once", { timeout: 30_000 }, async () => {
  const exec = scripted((_, n) =>
    n === 0
      ? call("report", { state: "ready", text: "보고 내용을 준비했습니다." })
      : n === 1
        ? call("report", { state: "ready", text: "보고 내용을 준비했습니다.", body: [{ kind: "markdown", text: "Only prose." }] })
        : n === 2
          ? call("report", draft)
          : say(""));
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
  await withPivot({ main, exec, builtin: { agentHome: "/tmp/pivot-test-home", workRoot: "/tmp/pivot-work", reportContract: "sections/1" } }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "report", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "보고 전달" });
    await withTimeout(main.whenCalls(4), "replayed delivery");
    await probe.mainIdle();
    const results = (await core.entries({ conversation: { ticketId }, limit: 50 })).items.filter((entry) => entry.kind === "tool_result" && entry.tool === "report").reverse();
    assert.equal(results.length, 3, "every report call got its own tool result");
    assert.match(results[0]!.text, /needs body, a list of sections/);
    assert.match(results[1]!.text, /body is a list of sections, not blocks/);
    assert.ok(results[2]!.text.includes("report accepted"), results[2]!.text);
    assert.match(main.calls[1]!.text, /relay the accepted Report/);
    assert.equal(messenger.sent.length, 1);
    const sent = messenger.sent[0]!.text;
    assert.ok(main.calls[0]!.text.includes(sent));
    assert.match(sent, /## 본문 전달[\s\S]*이 표는 보고 원문이 한 번에 전달되었음을 보여 줍니다[\s\S]*\| 원문 \| 한 번 도착 \|/);
    const entry = await core.lookupReport({ ticketId, seq: 1 });
    assert.ok(entry.result === "found");
    const surface = JSON.stringify(entry.report.surface);
    assert.match(surface, /"component":"Section"/);
    assert.match(surface, /"component":"Prose"/);
  });
});

test("the packaged tools keep prior work, decision and trade-offs on the same Console and messenger report", { timeout: 30_000 }, async () => {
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
  await withPivot({ main, exec, builtin: { agentHome: "/tmp/pivot-test-home", workRoot: "/tmp/pivot-work", reportContract: "sections/1" } }, async ({ core, messenger, probe }) => {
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

test("a failed Report uses a section with an honest unavailable note instead of a fabricated picture", { timeout: 30_000 }, async () => {
  const body = [{
    title: "실패와 복구",
    summary: "개발 서버가 화면을 그리기 전에 종료 코드 1로 끝났고 브라우저를 실행할 수 없어 캡처가 없습니다.",
    visuals: [{ kind: "markdown" as const, text: "실패가 화면이 그려지기 전에 났고 브라우저를 실행할 수 없어 캡처할 시각 자료가 없습니다.", visualEvidence: "unavailable" as const }],
  }];
  const exec = scripted((_, n) => (n === 0 ? call("report", { state: "failed", text: "개발 서버가 뜨지 않아 실패로 보고합니다.", body }) : say("")));
  await withPivot({ main: scripted(() => say("ok")), exec, builtin: { agentHome: "/tmp/pivot-test-home", workRoot: "/tmp/pivot-work", reportContract: "sections/1" } }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "failed", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "실패 보고" });
    await withTimeout(core.entries({ conversation: { ticketId }, limit: 50 }).then(async () => {
      for (let i = 0; i < 400; i++) {
        const page = await core.entries({ conversation: { ticketId }, limit: 50 });
        if (page.items.some((entry) => entry.kind === "tool_result" && entry.tool === "report")) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("expected the report tool result");
    }), "the failed report");
    await probe.mainIdle();
    const page = await core.entries({ conversation: { ticketId }, limit: 50 });
    const result = page.items.find((entry) => entry.kind === "tool_result" && entry.tool === "report");
    assert.ok(result !== undefined);
    assert.ok(result.text.startsWith("report accepted"), result.text);
    const entry = await core.lookupReport({ ticketId, seq: 1 });
    assert.ok(entry.result === "found");
    const surface = JSON.stringify(entry.report.surface);
    assert.match(surface, /"component":"Unavailable"/);
    assert.doesNotMatch(surface, /"component":"Picture"/, "honest unavailability never draws a picture");
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.latestReport?.state, "failed");
  });
});
