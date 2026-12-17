import assert from "node:assert/strict";
import { test } from "node:test";
import type { Report } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { selfCheckExecutor } from "./attention-kit.ts";
import { reportOf } from "../src/report-entry.ts";
import { call, observedTelemetry, say, scripted, SOURCE, whenAssigned, withPivot, withTimeout } from "./kit.ts";

const context = {
  version: "question/1" as const,
  goal: "회계팀이 주문 내역을 가져올 수 있게 파일을 만듭니다.",
  progress: "원장과 내보낸 주문의 합계를 대조했습니다.",
  issue: "가져오기 형식을 정해야 최종 파일을 만들 수 있습니다.",
  evidence: "스프레드시트에서 주문 번호 앞자리의 0이 사라졌습니다.",
  recommendation: "주문 번호를 보존하려면 JSON을 권합니다.",
};
const options = [
  { key: "json", label: "JSON", result: "문자열로 저장", pros: "앞자리 0 보존", cons: "변환 도구 필요", recommended: true },
  { key: "csv", label: "CSV", result: "쉼표로 구분", pros: "바로 열기 가능", cons: "주문 번호 손상 위험", recommended: false },
];
const text = "어떤 형식으로 내보낼까요?";
const interview = { questions: [{ text, options }] };

test("the report tool explains missing trade-offs, then stores the corrected decision once", { timeout: 30_000 }, async () => {
  const executor = selfCheckExecutor();
  let round = 0;
  const exec = scripted(() => {
    const draft = { state: "progress", text: "파일 형식 결정이 필요합니다.", context };
    if (++round === 1) return call("report", { ...draft, interview: { questions: [{ text, options: options.map(({ cons: _cons, ...choice }) => choice) }] } });
    if (round === 2) return call("report", { ...draft, interview });
    return say("finished");
  });
  const main = scripted(() => say("ok"));
  await withPivot({ main, exec, executor: executor.extension }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "export", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "export orders" });
    await withTimeout(exec.whenCalls(3), "corrected report result");
    await withTimeout(executor.whenIdle(), "executor handed the decision to the person");
    assert.deepEqual(executor.nudges, []);
    assert.match(exec.calls[1]!.text, /options\[0\]\.cons/);
    assert.match(exec.calls[2]!.text, /report accepted/);
    await withTimeout(main.whenCalls(1), "decision relay");
    const view = await core.read({ kind: "ticket", ticketId });
    assert.deepEqual(view?.latestReport?.context, context);
    assert.deepEqual(view?.questions.map(q => [q.id, q.context, q.options]), [["q1", context, options]]);
    const history = (await core.entries({ conversation: "main" })).items.filter(entry => entry.report?.ticketId === ticketId);
    assert.equal(history.length, 1);
    assert.deepEqual(history[0]?.report?.context, context);
    const messages = history[0]?.report?.interview?.messages;
    const model = messages?.find(message => "updateDataModel" in message);
    assert.ok(model && "updateDataModel" in model);
    assert.deepEqual(model.updateDataModel.value, {
      content: { questions: { q1: { text, options: options.map((option, index) => ({ number: index + 1, ...option })) } } },
      draft: { q1: [] },
      state: { q1: { state: "open" }, canSubmit: false },
    });
  });
});

test("custom executors cannot submit placeholder context, edits retain ids and history keeps the original", async () => {
  const telemetry = observedTelemetry();
  const main = scripted(() => say("ok"));
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "export", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "export orders" });
    await whenAssigned(pivot, telemetry, ticketId);
    const draft: Report = { state: "progress", text: "주문 파일을 준비했습니다.", ticketId, context, question: text };
    for (const issue of [" ", "q5 (blocking)", "짧음", text, context.progress]) {
      await assert.rejects(core.report({ ...draft, context: { ...context, issue } }), /issue/);
    }
    await assert.rejects(core.report({ ...draft, context: { ...context, version: "question/9" } } as unknown as Report), /version/);
    assert.equal((await core.report(draft)).result, "accepted");
    assert.equal((await core.report(draft)).result, "ignored");
    const updated = { ...context, progress: "두 형식으로 샘플을 만들어 검증했습니다." };
    assert.equal((await core.report({ ...draft, context: updated })).result, "accepted");
    await core.report({ state: "blocked", ticketId, text: draft.text, context: updated, interview });
    await withTimeout(main.whenCalls(3), "context revisions");
    const view = await core.read({ kind: "ticket", ticketId });
    assert.deepEqual(view?.questions.map(q => [q.id, q.blocking, q.context, q.options]), [["q1", true, updated, options]]);
    const revised = options.map(option => ({ ...option, cons: option.key === "csv" ? "수동 검수 필요" : option.cons }));
    await core.report({ state: "blocked", ticketId, text: draft.text, context: updated, interview: { questions: [{ text, options: revised }] } });
    await withTimeout(main.whenCalls(4), "revised trade-offs");
    const latest = await core.read({ kind: "ticket", ticketId });
    assert.deepEqual(latest?.questions.map(q => [q.id, q.reportSeq, q.options]), [["q1", 4, revised]]);
    const first = (await core.entries({ conversation: "main" })).items.find(entry => entry.report?.seq === 1);
    assert.deepEqual(first?.report?.context, context);
  });
});

test("unknown context versions leave the original question answerable", () => {
  const data = { ticketId: "t1", state: "blocked", seq: 1, text, opened: "q1" };
  const legacy = reportOf(data);
  assert.ok(legacy.report?.interview);
  assert.deepEqual(reportOf({ ...data, context: { ...context, version: "question/9" } }), legacy);
});

test("a decision Report draws Core's context blocks after the lead and the authored sections after them", { timeout: 30_000 }, async () => {
  const telemetry = observedTelemetry();
  const main = scripted(() => say("ok"));
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "export", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "export orders" });
    await whenAssigned(pivot, telemetry, ticketId);
    const section = (at: number) => ({ title: `섹션 ${at}`, summary: `구역 ${at}에 대한 요약을 이 문장으로 적었습니다.`, visuals: [{ kind: "markdown" as const, text: `Block ${at}.` }] });
    const body = Array.from({ length: 12 }, (_, index) => section(index + 1));
    const result = await core.report({ state: "progress", ticketId, text: "어떤 형식으로 내보낼까요?", body, question: text, context });
    assert.equal(result.result, "accepted", "12 authored sections plus Core's own context blocks fit");
    await assert.rejects(
      core.report({ state: "progress", ticketId, text: "too many", body: [...body, section(13)], context }),
      /at most 12 items/,
      "the authored section budget itself is unchanged",
    );
    const entry = (await core.entries({ conversation: "main" })).items.find(item => item.report?.ticketId === ticketId && item.report?.seq === 1);
    const update = entry?.report?.surface?.messages.find(message => "updateComponents" in message);
    assert.ok(update !== undefined && "updateComponents" in update, "the Report keeps its stored surface");
    const children = (update.updateComponents.components[0]?.children ?? []) as readonly unknown[];
    // Three context blocks come after the lead and before the 12 authored sections.
    assert.deepEqual(children, ["lead", "block-0", "block-1", "block-2", ...body.map((_, at) => `section-${at}`)], "the surface draws the context blocks and every authored section");
    const data = entry?.report?.surface?.messages.find(message => "updateDataModel" in message);
    assert.ok(data !== undefined && "updateDataModel" in data);
    const content = data.updateDataModel.value as { content?: { blocks?: { text?: string }[]; sections?: { title?: string }[] } };
    assert.equal(content.content?.blocks?.length, 3, "Core's context blocks stay the three prose blocks it draws");
    assert.deepEqual(content.content?.sections?.map(section => section.title), body.map(section => section.title));
    await withTimeout(main.whenCalls(1), "the decision relay");
  });
});
