// Main's own questions as first-class Question Report cards: the screenshot scenario with a withdrawn decision, an
// approved and used approval, an answered question and a pending question at 1440 and 390; internal ids, scopes,
// sources and quotes live only in the card's expandable history, never as raw prose rows. Also covers older stored
// entries loading cleanly and answering the pending question from its card.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import { type FakeEntry, launchBrowser, openConsole, startConsole, type Viewport } from "./page.ts";

const AT = 1_790_000_000_000;
const WIDE: Viewport = { width: 1440, height: 900 };
const NARROW: Viewport = { width: 390, height: 844 };
let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (dir === undefined) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
}

/** Text a person sees now: closed details are not rendered in the default transcript. */
async function visibleText(root: Locator): Promise<string> {
  return root.evaluate((node) => {
    const clone = node.cloneNode(true) as HTMLElement;
    for (const details of clone.querySelectorAll("details:not([open])")) details.remove();
    return (clone.textContent ?? "").replace(/\s+/g, " ");
  });
}

function mainAnswers(sent: readonly { route: string; body: unknown }[]) {
  return sent.filter(each => each.route === "say").map(({ body }) => {
    const { mainQuestionId, text } = body as { mainQuestionId: string; text: string };
    return [mainQuestionId, text];
  });
}

const SCOPE = { kind: "merge", target: "PR #772", into: "dev" } as const;
const ACTION = "PR #772를 dev에 리베이스 병합";

const SCENARIO: readonly FakeEntry[] = [
  { id: "u1", at: AT - 60_000, kind: "trigger", text: "질문을 question report 형태로 제시하는게 맞다고 보는대" },
  { id: "a1", at: AT - 50_000, kind: "assistant", text: "세 가지를 확인한 뒤 진행하겠습니다." },
  { id: "q1", at: AT - 49_000, kind: "question", text: "PR #772 범위로 진행할까요?", question: { event: "asked", id: "m1", text: "PR #772 범위로 진행할까요?", kind: "choice", blocking: false, askedAt: AT - 49_000, options: [
    { key: "go", number: 1, label: "진행", result: "PR #772를 dev에 리베이스 병합", recommended: true, pros: "최종 CI와 충돌을 바로 확인", cons: "검토 시간이 짧아짐" },
    { key: "wait", number: 2, label: "보류", result: "병합하지 않고 대기" },
  ] } },
  { id: "q2", at: AT - 48_000, kind: "question", text: "릴리스 노트에 적을까요?", question: { event: "asked", id: "m2", text: "릴리스 노트에 이 변경을 적을까요?", kind: "text", blocking: false, askedAt: AT - 48_000 } },
  { id: "q3", at: AT - 47_000, kind: "question", text: "리뷰어는 누구로 할까요?", question: { event: "asked", id: "m3", text: "리뷰어는 누구로 할까요?", kind: "choice", blocking: true, askedAt: AT - 47_000,
    context: { version: "question/1", goal: "병합 전 리뷰를 마칩니다", progress: "변경 사항을 올렸습니다", issue: "검토 담당자를 정해야 합니다", evidence: "담당자 목록이 비어 있습니다", recommendation: "변경한 모듈의 관리자를 권합니다" }, options: [
    { key: "self", number: 1, label: "직접", result: "내가 이력을 확인" },
    { key: "peer", number: 2, label: "동료", result: "동료가 검토", recommended: true },
  ] } },
  { id: "d1a", at: AT - 46_000, kind: "decision", text: "", decision: { record: "pending", id: "d1", source: { kind: "question", questionId: "m1" }, scope: SCOPE, resultingAction: ACTION, state: "pending", questionId: "m1", askedAt: AT - 46_000, updatedAt: AT - 46_000, at: AT - 46_000 } },
  { id: "d2a", at: AT - 45_000, kind: "decision", text: "", decision: { record: "pending", id: "d2", source: { kind: "question", questionId: "m2" }, scope: SCOPE, resultingAction: ACTION, state: "pending", questionId: "m2", askedAt: AT - 45_000, updatedAt: AT - 45_000, at: AT - 45_000 } },
  { id: "qc1", at: AT - 30_000, kind: "question", text: "", question: { event: "closed", id: "m1", at: AT - 30_000, by: "withdrawn" } },
  { id: "qc2", at: AT - 29_000, kind: "question", text: "", question: { event: "closed", id: "m2", at: AT - 29_000, by: "answer" } },
  { id: "d1b", at: AT - 30_000, kind: "decision", text: "", decision: { record: "pending", id: "d1", source: { kind: "question", questionId: "m1" }, scope: SCOPE, resultingAction: ACTION, state: "withdrawn", questionId: "m1", askedAt: AT - 46_000, updatedAt: AT - 30_000, at: AT - 30_000 } },
  { id: "d2b", at: AT - 28_000, kind: "decision", text: "", decision: { record: "pending", id: "d2", source: { kind: "question", questionId: "m2" }, scope: SCOPE, resultingAction: ACTION, state: "approved", questionId: "m2", askedAt: AT - 45_000, updatedAt: AT - 28_000, at: AT - 28_000 } },
  { id: "av1", at: AT - 27_000, kind: "decision", text: "", decision: { record: "approval", id: "a1", source: { kind: "message", triggerRef: "chat:1" }, scope: SCOPE, resultingAction: ACTION, state: "used", questionId: "m2", decisionId: "d2", quote: "병합", grantedAt: AT - 28_000, updatedAt: AT - 27_000, at: AT - 27_000 } },
];

for (const [name, viewport] of [["1440", WIDE], ["390", NARROW]] as const) {
  test(`${name}: Main questions render as clean Question Report cards with folded decision history, and answering updates the card`, async () => {
    const fixture = await startConsole({ tickets: [{ ticketId: "T1", displayId: "T-1", title: "릴리스 준비", status: "working", updatedAt: AT }], entries: { main: SCENARIO } });
    const { context, page } = await openConsole(browser, `${fixture.url}#/main`, viewport);
    try {
      const conv = page.locator('.conv[data-view="main"]');
      const cards = conv.locator(".main-question");
      await cards.first().waitFor();
      assert.equal(await cards.count(), 3, "one Question Report card per Main question");
      assert.deepEqual(
        await cards.evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-main-question"), node.getAttribute("data-question-state")])),
        [["m1", "withdrawn"], ["m2", "answered"], ["m3", "open"]],
      );
      assert.equal(await conv.locator(".decisions").count(), 0, "no raw decision prose row");
      assert.equal(await conv.locator(".waiting").count(), 0, "no duplicate waiting list card");
      assert.equal(await conv.locator(".decisions-ledger").count(), 0, "every record rode a question card");
      for (let index = 0; index < 3; index++) {
        assert.equal(await cards.nth(index).locator(".report-kind").textContent(), "질문");
      }
      const withdrawn = cards.nth(0);
      const answered = cards.nth(1);
      const pending = cards.nth(2);
      assert.match((await withdrawn.textContent()) ?? "", /철회됨/);
      assert.match((await withdrawn.textContent()) ?? "", /결정 철회됨/);
      assert.match((await answered.textContent()) ?? "", /답변함/);
      assert.match((await answered.textContent()) ?? "", /결정 승인됨/);
      assert.match((await answered.textContent()) ?? "", /승인 사용됨/);
      assert.match((await pending.textContent()) ?? "", /답변 대기/);
      assert.match((await pending.textContent()) ?? "", /답하기 전까지 멈춤/);
      assert.equal(await cards.locator(".interview-card .interview-question").count(), 3);
      assert.equal(await pending.locator(".interview-option").count(), 3, "two choices and the shared decline option");
      assert.equal(await pending.locator(".main-question-option").count(), 2);
      assert.match((await pending.textContent()) ?? "", /1\./);
      assert.match((await pending.textContent()) ?? "", /추천/);
      assert.equal(await pending.locator(".main-question-input").count(), 1, "free-text answer stays available");
      // Detailed ids, scopes, sources and quotes stay folded, not in the default transcript.
      const visible = await visibleText(conv);
      for (const raw of ["결정 d1 ·", "결정 d2 ·", "승인 a1 ·", "출처 question", "question m1", "question m2"]) {
        assert.equal(visible.includes(raw), false, `raw bookkeeping hidden: ${raw}`);
      }
      assert.doesNotMatch(visible, /\b(?:d1|d2|a1|m1|m2|m3)\b/, "internal ids stay out of the default transcript");
      for (const card of [withdrawn, answered]) {
        const details = card.locator("details.main-question-history");
        assert.equal(await details.count(), 1);
        assert.equal(await details.evaluate((node) => (node as HTMLDetailsElement).open), false, "history starts folded");
      }
      assert.equal(await pending.locator("details.main-question-history").count(), 0, "no history fold without a linked decision");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "no horizontal overflow");
      await pending.scrollIntoViewIfNeeded();
      for (const text of ["병합 전 리뷰를 마칩니다", "변경한 모듈의 관리자를 권합니다", "리뷰어는 누구로 할까요?"]) assert.equal(((await pending.textContent()) ?? "").split(text).length, 2);
      await shot(page, `after-${name}`);

      // Expanding one card shows its audit info: record ids, state, scope, source, quote and question id.
      await withdrawn.locator("details.main-question-history > summary").click();
      await withdrawn.locator("details.main-question-history[open]").waitFor();
      const withdrawnHistory = ((await withdrawn.locator("details.main-question-history").textContent()) ?? "").replace(/\s+/g, " ");
      for (const text of ["질문 m1", "철회됨", "결정 d1", "범위", "merge PR #772 into dev", "결과", ACTION, "출처", "질문 m1"]) {
        assert.ok(withdrawnHistory.includes(text), text);
      }
      await answered.locator("details.main-question-history > summary").click();
      await answered.locator("details.main-question-history[open]").waitFor();
      const answeredHistory = ((await answered.locator("details.main-question-history").textContent()) ?? "").replace(/\s+/g, " ");
      for (const text of ["질문 m2", "답변함", "결정 d2", "승인됨", "승인 a1", "사용됨", "범위", "merge PR #772 into dev", "결과", ACTION, "출처", "message chat:1", "인용", "병합"]) {
        assert.ok(answeredHistory.includes(text), text);
      }
      await answered.locator('[data-history-record="approval"]').scrollIntoViewIfNeeded();
      await shot(page, `after-history-${name}`);

      // Answering the pending choice card sends its id, and its close updates the same card without adding one.
      await pending.locator(".main-question-option").first().click();
      await pending.locator(".main-question-sent").waitFor();
      assert.deepEqual(
        mainAnswers(fixture.sent),
        [["m3", "선택: 직접"]],
      );
      fixture.push("main", [{ id: "qc3", at: AT + 5_000, kind: "question", text: "", question: { event: "closed", id: "m3", at: AT + 5_000, by: "answer" } }]);
      await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .main-question[data-main-question="m3"]')?.getAttribute("data-question-state") === "answered");
      assert.equal(await cards.count(), 3, "answering never duplicates a card");
      assert.equal(await pending.locator(".main-question-controls").count(), 0);
      assert.match((await pending.textContent()) ?? "", /답변함/);
      assert.equal(await conv.locator(".decisions").count(), 0);
    } finally {
      await context.close();
      await fixture.close();
    }
  });
}

for (const [name, viewport] of [["1440", WIDE], ["390", NARROW]] as const) {
  test(`${name}: Main's Question Report arrives in the Inbox, opens its card in Main, and answering removes the unread arrival`, async () => {
    const fixture = await startConsole({ tickets: [], entries: { main: SCENARIO } });
    const { context, page } = await openConsole(browser, `${fixture.url}#/new`, viewport);
    try {
      if (viewport.width === NARROW.width) await page.click(".drawer-left-toggle");
      const sidebar = page.locator(".sidebar .inbox-rows");
      await sidebar.waitFor();
      const bands = (await sidebar.locator(".inbox-band").allTextContents()).join("|");
      assert.match(bands, /새 도착1안 읽음 1/, "the open Main question is one unread new arrival");
      const row = sidebar.locator('.inbox-main-question[data-inbox-main-question="m3"]');
      await row.waitFor();
      assert.equal(await row.getAttribute("data-unread"), "1");
      assert.match((await row.textContent()) ?? "", /리뷰어는 누구로 할까요\?/);
      assert.match((await row.textContent()) ?? "", /질문/);
      assert.equal(await sidebar.locator(".inbox-main-question").count(), 1, "answered and withdrawn questions do not enter the Inbox");
      await shot(page, `after-inbox-${name}`);

      await row.locator(".inbox-open").click();
      const conv = page.locator('.conv[data-view="main"]');
      const card = conv.locator('.main-question[data-main-question="m3"]');
      await card.waitFor();
      assert.equal(await conv.locator(".main-question").count(), 3, "Main draws one card per question record, never a duplicate");
      assert.equal(await conv.locator('.main-question[data-main-question="m3"]').count(), 1);
      assert.equal(await card.getAttribute("data-question-state"), "open");
      assert.equal(await conv.locator(".decisions").count(), 0);
      if (viewport.width === NARROW.width) await page.click(".drawer-left-toggle");
      await page.waitForFunction(() => {
        const entry = document.querySelector('.sidebar .inbox-main-question[data-inbox-main-question="m3"]');
        return entry !== null && entry.getAttribute("data-unread") !== "1";
      });
      assert.equal(await sidebar.locator(".inbox-unread-total").count(), 0, "opening the card clears the arrival's unread state");
      assert.match((await sidebar.locator('.inbox-main-question[data-inbox-main-question="m3"]').textContent()) ?? "", /읽음/);
      if (viewport.width === NARROW.width) await page.click(".drawer-left-toggle");

      await card.locator(".main-question-option").first().click();
      await card.locator(".main-question-sent").waitFor();
      assert.deepEqual(
        mainAnswers(fixture.sent),
        [["m3", "선택: 직접"]],
      );
      fixture.push("main", [{ id: "qc3", at: AT + 5_000, kind: "question", text: "", question: { event: "closed", id: "m3", at: AT + 5_000, by: "answer" } }]);
      await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .main-question[data-main-question="m3"]')?.getAttribute("data-question-state") === "answered");
      assert.equal(await conv.locator(".main-question").count(), 3, "answering updates the one card without adding another");
      assert.equal(await card.locator(".main-question-controls").count(), 0);
      assert.match((await card.textContent()) ?? "", /답변함/);
      if (viewport.width === NARROW.width) await page.click(".drawer-left-toggle");
      await page.waitForFunction(() => document.querySelectorAll('.sidebar .inbox-main-question[data-inbox-main-question="m3"]').length === 0);
      assert.equal(await page.locator(".sidebar .inbox-unread-total").count(), 0, "answering removes the unread arrival");
      assert.equal(await page.locator(".sidebar .inbox-main-question").count(), 0);
      await shot(page, `after-inbox-${name}-answered`);
    } finally {
      await context.close();
      await fixture.close();
    }
  });
}

const PINNED: readonly FakeEntry[] = [
  { id: "q4", at: AT - 60_000, kind: "question", text: "PR #777을 dev에 병합할까요?", question: { event: "asked", id: "m4", text: "PR #777을 dev에 병합할까요?", kind: "choice", blocking: false, askedAt: AT - 60_000, options: [
    { key: "yes", number: 1, label: "병합", result: "dev에 리베이스 병합", recommended: true },
    { key: "no", number: 2, label: "보류", result: "대기" },
  ] } },
  { id: "d9", at: AT - 50_000, kind: "decision", text: "", decision: { record: "pending", id: "d9", source: { kind: "main" }, scope: { kind: "merge", target: "PR #777", into: "dev" }, resultingAction: "PR #777을 dev에 병합", state: "pending", updatedAt: AT - 50_000, at: AT - 50_000 } },
  { id: "qc4", at: AT - 45_000, kind: "question", text: "", question: { event: "closed", id: "m4", at: AT - 45_000, by: "answer" } },
  { id: "d4a", at: AT - 44_000, kind: "decision", text: "", decision: { record: "pending", id: "d4", source: { kind: "question", questionId: "m4" }, scope: SCOPE, resultingAction: ACTION, state: "pending", questionId: "m4", updatedAt: AT - 44_000, at: AT - 44_000 } },
  { id: "d4b", at: AT - 43_000, kind: "decision", text: "", decision: { record: "pending", id: "d4", source: { kind: "question", questionId: "m4" }, scope: SCOPE, resultingAction: ACTION, state: "approved", questionId: "m4", updatedAt: AT - 43_000, at: AT - 43_000 } },
  { id: "av2", at: AT - 42_000, kind: "decision", text: "", decision: { record: "approval", id: "a2", source: { kind: "message", triggerRef: "chat:1" }, scope: SCOPE, resultingAction: ACTION, state: "used", questionId: "m4", decisionId: "d4", quote: "병합", grantedAt: AT - 43_000, updatedAt: AT - 42_000, at: AT - 42_000 } },
  { id: "av3", at: AT - 41_000, kind: "decision", text: "", decision: { record: "approval", id: "a3", source: { kind: "message", triggerRef: "chat:2" }, scope: SCOPE, resultingAction: ACTION, state: "used", questionId: "m4", decisionId: "d4", quote: "병합", grantedAt: AT - 43_000, updatedAt: AT - 41_000, at: AT - 41_000 } },
  { id: "reply", at: AT - 30_000, kind: "assistant", text: "PR #777을 dev에 리베이스 병합했습니다. CI와 리뷰를 확인했습니다." },
];

for (const [name, viewport] of [["1440", WIDE], ["390", NARROW]] as const) {
  test(`${name}: answering a question and recording used approvals never pins ledger rows below Main's later reply`, async () => {
    const fixture = await startConsole({ tickets: [], entries: { main: PINNED } });
    const { context, page } = await openConsole(browser, `${fixture.url}#/main`, viewport);
    try {
      const conv = page.locator('.conv[data-view="main"]');
      const card = conv.locator('.main-question[data-main-question="m4"]');
      await card.waitFor();
      assert.equal(await card.getAttribute("data-question-state"), "answered");
      assert.deepEqual(await card.locator(".question-decision-flag").allTextContents(), ["결정 승인됨", "승인 사용됨", "승인 사용됨"], "the approvals ride their linked m4 card");
      assert.equal(await conv.locator(".decisions").count(), 0, "no raw decision row");
      assert.equal(await conv.locator(".decisions-ledger").count(), 1, "only the unlinked record keeps a folded ledger row");
      const order = await conv.locator(".conv-rows").evaluate((root) => [...root.children]
        .filter((node): node is HTMLElement => node instanceof HTMLElement && node.classList.contains("row"))
        .map((node) => node.classList.contains("assistant") ? `assistant:${node.textContent?.includes("PR #777을 dev에 리베이스 병합했습니다")}`
          : node.classList.contains("main-question") ? "question"
          : node.classList.contains("decisions-ledger") ? "ledger" : node.className));
      assert.deepEqual(order, ["question", "ledger", "assistant:true"], "the unlinked ledger sits at its own time, and Main's reply stays last");
      const trailing = await conv.locator(".row.assistant").last().evaluate((node) => {
        const after: string[] = [];
        for (let next = node.nextElementSibling; next !== null; next = next.nextElementSibling) if (next.classList.contains("row")) after.push(next.className);
        return after;
      });
      assert.deepEqual(trailing, [], "no raw or ledger row under the Main reply");
      await shot(page, `after-pinned-${name}`);
    } finally {
      await context.close();
      await fixture.close();
    }
  });
}

test("two browsers share Inbox marks and open a question older than the first page exactly once", async () => {
  const main: FakeEntry[] = [...SCENARIO, ...Array.from({ length: 120 }, (_, i) => ({ id: `after-${i}`, at: AT + i, kind: "assistant", text: `작업 기록 ${i}` }))];
  const tickets = [{ ticketId: "T1", title: "배포 일정", status: "attention", updatedAt: AT,
    questions: [{ id: "q1", text: "어느 날짜로 정할까요?", blocking: false, askedAt: AT }] }];
  const fixture = await startConsole({ tickets, entries: { main } });
  const wide = await openConsole(browser, fixture.url, WIDE);
  const phone = await openConsole(browser, fixture.url, NARROW);
  const row = '.sidebar [data-inbox-main-question="m3"]';
  const card = '.conv[data-view="main"] [data-main-question="m3"]';
  try {
    await phone.page.click(".drawer-left-toggle");
    for (const page of [wide.page, phone.page]) {
      await page.locator(row).waitFor();
      assert.equal(await page.locator(card).count(), 0);
      assert.equal(await page.locator(row).getAttribute("data-unread"), "1");
      await shot(page, `before-${page.viewportSize()?.width}`);
    }
    await wide.page.locator(row).locator(".inbox-open").click();
    await wide.page.locator(card).waitFor();
    await wide.page.locator(`${row}:not([data-unread])`).waitFor();
    await phone.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await phone.page.locator(`${row}:not([data-unread])`).waitFor();
    await phone.page.locator(row).locator(".inbox-action").click();
    await phone.page.locator(".inbox-aside summary").click();
    await wide.page.reload();
    await wide.page.locator(".inbox-aside summary").click();
    for (const page of [wide.page, phone.page]) {
      assert.equal(await page.locator(row).count(), 1);
      assert.equal(await page.locator(row).getAttribute("data-unread"), null);
      await shot(page, `later-${page.viewportSize()?.width}`);
    }
    await wide.page.locator(row).locator(".inbox-action").click();
    await wide.page.locator(".inbox-aside").waitFor({ state: "detached" });
    await wide.page.locator(row).locator(".inbox-open").click();
    await wide.page.locator(card).locator(".main-question-option").first().click();
    await wide.page.locator(card).locator(".main-question-sent").waitFor();
    assert.deepEqual(mainAnswers(fixture.sent), [["m3", "선택: 직접"]]);
    fixture.push("main", [{ id: "closed", at: AT + 121, kind: "question", question: { event: "closed", id: "m3", by: "answer", at: AT + 121 } }]);
    for (const page of [wide.page, phone.page]) await page.locator(row).waitFor({ state: "detached" });
    fixture.push("main", [{ id: "more", at: AT + 122, kind: "question", question: { event: "asked", id: "m4", text: "추가 확인", askedAt: AT + 122, blocking: false } }]);
    const next = '.sidebar [data-inbox-main-question="m4"]';
    for (const page of [wide.page, phone.page]) await page.locator(next).waitFor();
    fixture.push("main", [{ id: "withdrawn", at: AT + 123, kind: "question", question: { event: "closed", id: "m4", by: "withdrawn", at: AT + 123 } }]);
    for (const page of [wide.page, phone.page]) await page.locator(next).waitFor({ state: "detached" });

    const ticket = '.sidebar [data-inbox-question="question:T1:q1"]';
    await wide.page.locator(ticket).locator(".inbox-open").click();
    await wide.page.locator(`${ticket}:not([data-unread])`).waitFor();
    await wide.page.locator(ticket).locator(".inbox-action").click();
    await wide.page.locator(".inbox-aside summary").click();
    await phone.page.reload();
    await phone.page.click(".drawer-left-toggle");
    await phone.page.locator(".inbox-aside summary").click();
    for (const page of [wide.page, phone.page]) {
      assert.equal(await page.locator(ticket).count(), 1);
      assert.match((await page.locator(ticket).textContent()) ?? "", /읽음/);
      await shot(page, `ticket-${page.viewportSize()?.width}`);
    }
  } finally {
    await wide.context.close();
    await phone.context.close();
    await fixture.close();
  }
});

test("answering a Main question never handles an unrelated legacy Ticket Report", async () => {
  const handles: string[] = [];
  const fixture = await startConsole({
    tickets: [{ ticketId: "T1", title: "Legacy report", status: "completed", updatedAt: AT - 30_000, latestReport: { state: "ready", text: "예전 보고", receivedAt: AT - 30_000 } }],
    entries: { main: [
      { id: "q4", at: AT - 20_000, kind: "question", text: "병합할까요?", question: { event: "asked", id: "m4", text: "병합할까요?", kind: "choice", blocking: false, askedAt: AT - 20_000, options: [{ key: "yes", number: 1, label: "병합", result: "진행" }, { key: "no", number: 2, label: "보류", result: "대기" }] } },
      { id: "q5", at: AT - 10_000, kind: "question", text: "한 줄 메모?", question: { event: "asked", id: "m5", text: "한 줄 메모?", kind: "text", blocking: false, askedAt: AT - 10_000 } },
    ] },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, WIDE);
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/inbox/T1/handle")) handles.push(request.url());
  });
  try {
    const sidebar = page.locator(".sidebar .inbox-rows");
    await sidebar.waitFor();
    const legacy = sidebar.locator('.inbox-report[data-inbox-report="T1"]');
    await legacy.waitFor();
    const conv = page.locator('.conv[data-view="main"]');
    const m4 = conv.locator('.main-question[data-main-question="m4"]');
    const m5 = conv.locator('.main-question[data-main-question="m5"]');
    // A sequence-less legacy Report arms the reply target; opening a Main question from the Inbox clears it.
    await legacy.locator(".inbox-open").click();
    await sidebar.locator('.inbox-main-question[data-inbox-main-question="m4"] .inbox-open').click();
    await m4.locator(".main-question-input").fill("내일");
    await m4.locator(".main-question-option").first().click();
    await m4.locator(".main-question-sent").waitFor();
    fixture.push("main", [{ id: "qc4", at: AT, kind: "question", text: "", question: { event: "closed", id: "m4", at: AT, by: "answer" } }]);
    await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .main-question[data-main-question="m4"]')?.getAttribute("data-question-state") === "answered");
    assert.deepEqual(handles, [], "answering m4 did not handle the unrelated legacy Report");
    // Answering directly on a Main card also suppresses an armed legacy Report reply target.
    await legacy.locator(".inbox-open").click();
    await m5.locator(".main-question-input").fill("메모입니다");
    await m5.locator(".main-question-send").click();
    await m5.locator(".main-question-sent").waitFor();
    assert.deepEqual(handles, [], "the direct card answer did not handle the legacy Report either");
    assert.deepEqual(fixture.sent.filter(item => item.route === "say").map(item => (item.body as { mainOptionKey?: string }).mainOptionKey), ["yes", undefined]);
    assert.deepEqual(mainAnswers(fixture.sent), [["m4", "선택: 병합 / 추가 의견: 내일"], ["m5", "메모입니다"]]);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("older stored question and decision entries load cleanly: cards and one folded ledger, never raw prose", async () => {
  const oldEntries: readonly FakeEntry[] = [
    { id: "a1", at: AT - 40_000, kind: "assistant", text: "예전 기록을 불러왔습니다." },
    { id: "q1", at: AT - 30_000, kind: "question", text: "예전 질문", question: { event: "asked", id: "m1", text: "예전 질문을 진행할까요?", kind: "choice", blocking: false, askedAt: AT - 30_000, options: [
      { key: "yes", label: "예", result: "진행" },
      { key: "no", label: "아니오", result: "중단" },
    ] } },
    { id: "qc1", at: AT - 20_000, kind: "question", text: "", question: { event: "closed", id: "m1", at: AT - 20_000, by: "withdrawn" } },
    { id: "d1", at: AT - 25_000, kind: "decision", text: "", decision: { record: "pending", id: "d1", source: { kind: "question", questionId: "m1" }, scope: { kind: "merge", target: "PR #1", into: "dev" }, resultingAction: "merge PR #1 into dev", state: "withdrawn", questionId: "m1", updatedAt: AT - 20_000, at: AT - 20_000 } },
    { id: "d9", at: AT - 10_000, kind: "decision", text: "", decision: { record: "pending", id: "d9", source: { kind: "ticket", ticketId: "T9", reportSeq: 2 }, scope: { kind: "restart", target: "host", into: "dev" }, resultingAction: "restart host", state: "pending", updatedAt: AT - 10_000, at: AT - 10_000 } },
  ];
  const fixture = await startConsole({ tickets: [], entries: { main: oldEntries } });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, WIDE);
  try {
    const conv = page.locator('.conv[data-view="main"]');
    const cards = conv.locator(".main-question");
    await cards.first().waitFor();
    assert.equal(await cards.count(), 1);
    assert.equal(await cards.first().getAttribute("data-main-question"), "m1");
    assert.equal(await cards.first().getAttribute("data-question-state"), "withdrawn");
    assert.match((await cards.first().textContent()) ?? "", /결정 철회됨/);
    assert.equal(await cards.first().locator(".main-question-option").count(), 0, "a closed question shows its state, not controls");
    assert.equal(await conv.locator(".waiting").count(), 0);
    // The record with no question card sits in one folded ledger row, not as a raw prose line.
    const ledger = conv.locator(".decisions-ledger");
    await ledger.waitFor();
    assert.equal(await ledger.getAttribute("data-decision-count"), "1");
    assert.equal(await conv.locator(".decisions").count(), 0);
    const visible = await visibleText(conv);
    assert.doesNotMatch(visible, /\b(?:d1|d9|m1)\b/, "ids stay out of the folded transcript");
    assert.equal(visible.includes("restart host"), false, "scope and action stay folded");
    await ledger.locator("summary").click();
    await ledger.locator("details[open]").waitFor();
    const ledgerText = ((await ledger.textContent()) ?? "").replace(/\s+/g, " ");
    for (const text of ["결정 d9", "대기", "restart", "restart host", "ticket T9 report 2"]) assert.ok(ledgerText.includes(text), text);
    await cards.first().locator("details.main-question-history > summary").click();
    const historyText = ((await cards.first().locator("details.main-question-history").textContent()) ?? "").replace(/\s+/g, " ");
    for (const text of ["질문 m1", "철회됨", "결정 d1", "merge PR #1 into dev"]) assert.ok(historyText.includes(text), text);
  } finally {
    await context.close();
    await fixture.close();
  }
});
