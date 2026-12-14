// A Report's cards stage choices; the shared chat composer answers one open question at a time. Only answering all
// of the Report's questions handles it quietly. Cold links read the named Report directly, and ordinary follow-ups name the Report.
import assert from "node:assert/strict";
import { reportOf } from "@pivot/core";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";

const AT = 1_790_000_000_000;
const CATALOG = "https://example.org/pivot/catalogs/interview/v1";

let browser: Browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

type Option = { readonly key: string; readonly label: string; readonly result: string; readonly pros?: string; readonly cons?: string };
type Question = { readonly id: string; readonly text: string; readonly required: boolean; readonly options?: readonly Option[] };

const SCOPE: Question = {
  id: "q1",
  text: "74건만 볼까요, 전체 142건을 쓸까요?",
  required: true,
  options: [
    { key: "a", label: "2024년 이후 74건", result: "최신 구조만 본문에", pros: "빠른 검토", cons: "이전 추세 누락" },
    { key: "b", label: "전체 142건", result: "연도별로 묶어 본문에 모두" },
  ],
};
const SINCE: Question = { id: "q2", text: "어느 해부터 셀까요?", required: true };
/** The Interview a Report carries for `questions`, as the core's surface messages put it. */
function interviewOf(questions: readonly Question[]) {
  const surfaceId = "interview:T1:3";
  return {
    messages: [
      { version: "1.0", createSurface: { surfaceId, catalogId: CATALOG } },
      {
        version: "1.0",
        updateComponents: {
          surfaceId,
          components: [
            { id: "root", component: "Interview", title: { "@path": "/content/title" }, children: [...questions.map((question) => question.id), "submit"] },
            ...questions.map((question) => ({
              id: question.id,
              component: "Question",
              questionId: question.id,
              kind: question.options === undefined ? "text" : "choice",
              text: { "@path": `/content/questions/${question.id}/text` },
              ...(question.options === undefined ? {} : { options: { "@path": `/content/questions/${question.id}/options` }, selection: { "@path": `/draft/${question.id}` } }),
              state: { "@path": `/state/${question.id}/state` },
              blocking: true,
              required: question.required,
            })),
            { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
          ],
        },
      },
      {
        version: "1.0",
        updateDataModel: {
          surfaceId,
          path: "/",
          value: {
            content: { title: "본문에 사용할 자료 범위", questions: Object.fromEntries(questions.map((question) => [question.id, { text: question.text, ...(question.options === undefined ? {} : { options: question.options }) }])) },
            records: { ticketId: "T1", state: "blocked", askedAt: AT, readAt: AT },
            draft: Object.fromEntries(questions.map((question) => [question.id, ""])),
            state: { ...Object.fromEntries(questions.map((question) => [question.id, { state: "open" }])), canSubmit: false },
          },
        },
      },
    ],
  };
}

const ASK = { state: "blocked", text: "공개 자료 142건을 모았습니다. 범위를 정해 주세요.", receivedAt: AT, seq: 3 };
const DOC = ".report-page[data-report-view='report:T1:3']";

/** A console whose T1 asks `questions` in its Report #3, which sits in Main. */
function asking(questions: readonly Question[], state = "blocked") {
  const report = { ...ASK, state };
  return startConsole({
    tickets: [
      {
        ticketId: "T1",
        title: "공개 자료 조사",
        status: state === "progress" ? "attention" : "blocked",
        updatedAt: AT,
        latestReport: report,
        questions: questions.map((question) => ({ id: question.id, text: question.text, blocking: state !== "progress", askedAt: AT, reportSeq: report.seq })),
      },
    ],
    entries: {
      main: [{ id: "r1", at: AT, kind: "report", text: `[report ticket T1] state: ${state}\n${ASK.text}`, report: { ...report, ticketId: "T1", interview: interviewOf(questions) } }],
    },
  });
}

/** Every quiet or explicit handle the page posts for T1, in order. */
function handlesOf(page: Page): unknown[] {
  const handles: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/inbox/T1/handle")) handles.push(request.postDataJSON());
  });
  return handles;
}

const answerBodies = (sent: readonly { readonly route: string; readonly body: unknown }[]) =>
  sent.filter((each) => each.route === "answer").map((each) => each.body as { answers: readonly string[]; trigger: { text: string } });

const viewports: readonly { viewport: Viewport; name: string }[] = [
  { viewport: DESKTOP, name: "desktop" },
  { viewport: PHONE, name: "phone" },
];

for (const { viewport, name } of viewports) {
  test(`${name}: progress question opens from Inbox and its chat composer sends one answer at a time`, async () => {
    const server = await asking([SCOPE, SINCE], "progress");
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
      const handles = handlesOf(page);
      try {
        // A Question Report is one card in Main, and its question is drawn outside the card's fold.
        const group = page.locator('.conv[data-view="main"] .report-group');
        await group.locator('.report-pointer[data-pointer="waiting"]').waitFor();
        assert.equal(await group.locator(".report-item").count(), 0, "a shut group builds no body at all");
        await group.locator(".report-group-head").click();
        await page.waitForSelector('.conv[data-view="main"] [data-interview-question="q1"]', { state: "attached" });
        if (viewport.width === PHONE.width) await page.click('.drawer-left-toggle');
        await page.waitForSelector('.inbox-question-row[data-inbox-question="question:T1:q1"]');
        assert.equal(await page.locator('.inbox-report[data-inbox-report="T1"]').count(), 0);
        assert.equal(await page.locator('.inbox-unread-total, .inbox-unread-count').count(), 0);
        assert.match((await page.locator('.inbox-band').first().textContent()) ?? "", /정할 것1/);
        await page.click('.inbox-question-row[data-inbox-question="question:T1:q1"] .inbox-open');
        await page.waitForSelector(`${DOC} [data-interview-question="q1"]`);
        assert.match(await page.locator(`${DOC} .report-body`).textContent() ?? "", /공개 자료 142건을 모았습니다[\s\S]*74건만 볼까요/);
        assert.match(await page.locator(`${DOC} [data-interview-option="a"]`).textContent() ?? "", /장점\s*빠른 검토\s*단점\s*이전 추세 누락/);
        assert.equal(await page.locator(`${DOC} .interview-form`).evaluate((el) => getComputedStyle(el).borderTopWidth), "0px");
        assert.equal(await page.locator(`${DOC} [data-interview-question="q1"] .prose`).evaluate((el) => getComputedStyle(el).borderLeftWidth), "2px");
        assert.equal(await page.locator('.location-bar .report-action:has-text("Main 대화로")').isEnabled(), true);
        assert.match((await page.textContent(`${DOC} .report-gate`)) ?? "", /확인함으로 닫을 수 없습니다/);
        assert.equal(await page.textContent(`${DOC} .report-flag`), "답변 필요");
        assert.equal(await page.getAttribute(`${DOC} .report-flag`, "data-report-kind"), "question");
        assert.equal(await page.locator(`${DOC} .interview-form textarea, ${DOC} .interview-form button`).count(), 0);
        assert.equal(await page.locator(".location-bar .report-handle").count(), 0);
        await page.check(`${DOC} [data-interview-option="b"] input`);
        await page.fill(`${DOC} .composer-input`, "부록에는 연도별로 묶어 주세요.");
        assert.equal(answerBodies(server.sent).length, 0, "selecting only stages");
        await page.click(`${DOC} .composer-send`);
        await page.waitForFunction(() => document.querySelector('[data-interview-question="q1"]')?.textContent?.includes("답변함"));
        assert.deepEqual(answerBodies(server.sent)[0]!.answers, ["q1"]);
        assert.equal(answerBodies(server.sent)[0]!.trigger.text, "선택: 전체 142건 / 추가 의견: 부록에는 연도별로 묶어 주세요.");
        assert.deepEqual(handles, [], "the other question keeps the Report open");
        await page.focus(`${DOC} [data-interview-question="q2"]`);
        await page.fill(`${DOC} .composer-input`, "2019년부터");
        await page.press(`${DOC} .composer-input`, "Enter");
        await page.waitForFunction(() => document.querySelector(".status-line")?.textContent === "답변 → T-1 Executor · Main에 확인 알림 없음");
        assert.deepEqual(answerBodies(server.sent).map((body) => body.answers), [["q1"], ["q2"]]);
        assert.equal(answerBodies(server.sent)[1]!.trigger.text, "2019년부터");
        assert.equal(server.sent.some((each) => each.route === "say"), false);
        assert.deepEqual(handles.at(-1), { how: "read", report: { seq: 3, receivedAt: AT } });
      } finally { await context.close(); }
    } finally { await server.close(); }
  });
}

test("a long stored question stays one unaccented passage with its inline code", async () => {
  const text = "We reproduced the delay with two queued messages. Can you check the `submit` record? If it is missing, we will document the workaround.";
  const report = reportOf({ ...ASK, text, ticketId: "T1", opened: "q1", at: AT, evidence: "queue trace" }).report;
  assert.ok(report?.interview && report.surface);
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Legacy question", status: "blocked", updatedAt: AT, latestReport: { ...ASK, text },
      questions: [{ id: "q1", text, blocking: true, askedAt: AT, reportSeq: 3 }] }],
    entries: { main: [{ id: "implicit", kind: "report", at: AT, report }] },
  });
  const { context, page } = await openConsole(browser, `${server.url}#/report/T1/3`, PHONE);
  try {
    const passage = page.locator(`${DOC} .interview-question .prose`);
    assert.equal(await passage.textContent(), text.replaceAll("`", ""));
    assert.equal(await page.locator(`${DOC} .report-body code`).count(), 1);
    assert.equal(await page.locator(`${DOC} .report-evidence pre`).textContent(), "queue trace");
    assert.equal(await passage.evaluate((el) => getComputedStyle(el).borderLeftWidth), "0px");
  } finally { await context.close(); await server.close(); }
});

test("a legacy interim question without an Interview shows context and the complete ask above the composer", async () => {
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Legacy question", status: "blocked", updatedAt: AT, latestReport: ASK,
      questions: [{ id: "q1", text: "Which date range?", blocking: true, askedAt: AT, reportSeq: 3 }] }],
    entries: { main: [{ id: "legacy", kind: "report", at: AT, report: { ...ASK, ticketId: "T1", text: "Check `dates` first." } }] },
  });
  const { context, page } = await openConsole(browser, `${server.url}#/new`, DESKTOP);
  try {
    await page.getByRole("button", { name: "정할 것 열기" }).click();
    await page.waitForSelector(`${DOC} .report-gate`);
    assert.equal(new URL(page.url()).hash, "#/report/T1/3");
    await page.goBack();
    await page.click('.inbox-question-row .inbox-open');
    await page.waitForSelector(`${DOC} .report-gate`);
    assert.match((await page.textContent(`${DOC} .report-body`)) ?? "", /Which date range\?/);
    assert.equal(await page.locator(`${DOC} .report-body code`).textContent(), "dates");
    await page.fill(`${DOC} .composer-input`, "Since 2020");
    await page.click(`${DOC} .composer-send`);
    await page.waitForFunction(() => document.querySelector(".status-line")?.textContent?.startsWith("답변 →") === true);
    assert.deepEqual(answerBodies(server.sent)[0]!.answers, ["q1"]);
  } finally { await context.close(); await server.close(); }
});

test("a Report choice can be declined with its comment in chat", async () => {
  const server = await asking([SCOPE]);
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/report/T1/3`, PHONE);
    try {
      await page.waitForSelector(`${DOC} [data-interview-option=""] input`);
      await page.check(`${DOC} [data-interview-option=""] input`);
      await page.fill(`${DOC} .composer-input`, "다른 범위를 제안합니다");
      await page.click(`${DOC} .composer-send`);
      await page.waitForSelector(`${DOC} .interview-card[data-interview-state="sent"]`);
      assert.equal(answerBodies(server.sent)[0]!.trigger.text, "선택: 선택 안함 / 추가 의견: 다른 범위를 제안합니다");
    } finally { await context.close(); }
  } finally { await server.close(); }
});

test("a staged question cannot redirect a different Report's follow-up, and survives returning to its own Report", async () => {
  const older = { state: "ready", text: "Earlier report", receivedAt: AT - 10_000, seq: 1 };
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Two reports", status: "blocked", updatedAt: AT, latestReport: ASK, questions: [{ id: SCOPE.id, text: SCOPE.text, blocking: true, askedAt: AT }] }],
    entries: { main: [
      { id: "r0", at: older.receivedAt, kind: "report", report: { ...older, ticketId: "T1" } },
      { id: "r1", at: AT, kind: "report", report: { ...ASK, ticketId: "T1", interview: interviewOf([SCOPE]) } },
    ] },
  });
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/report/T1/3`, DESKTOP);
    try {
      await page.check(`${DOC} [data-interview-option="b"] input`);
      await page.evaluate(() => { location.hash = "#/report/T1/1"; });
      const other = ".report-page[data-report-view='report:T1:1']";
      await page.fill(`${other} .composer-input`, "Follow up on the earlier report");
      await page.press(`${other} .composer-input`, "Enter");
      await page.waitForFunction(() => document.querySelector(".status-line")?.textContent?.startsWith("후속 요청 → Main") === true);
      assert.equal(answerBodies(server.sent).length, 0, "the staged question is not answered from another Report");
      assert.deepEqual(server.sent.filter((each) => each.route === "say").map((each) => (each.body as { text: string }).text), ["About Ticket T1, Report #1:\nFollow up on the earlier report"]);
      await page.evaluate(() => { location.hash = "#/report/T1/3"; });
      await page.click(`${DOC} .composer-send`);
      await page.waitForSelector(`${DOC} .interview-card[data-interview-state="sent"]`);
      assert.equal(answerBodies(server.sent)[0]!.trigger.text, "선택: 전체 142건");
    } finally { await context.close(); }
  } finally { await server.close(); }
});

test("a live Report opens without a lookup, including on a return visit", async (t) => {
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Live", status: "working", updatedAt: AT }],
    entries: { main: [] },
  });
  t.after(() => server.close());
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  t.after(() => context.close());
  server.push("main", [{ id: "r", kind: "report", at: AT, report: { ticketId: "T1", seq: 1, receivedAt: AT, state: "progress", text: "실시간 진행 상황" } }]);
  await page.locator('.report-group[data-report-seq="1"]').waitFor();
  const reads: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/(history|tickets\/T1\/reports|inbox\/T1\/seen)/.test(request.url())) reads.push(request.url());
  });
  for (let visit = 0; visit < 2; visit++) {
    await page.goto(`${server.url}#/report/T1/1`);
    await page.locator(".report-body").filter({ hasText: "실시간 진행 상황" }).waitFor();
    await page.goto(`${server.url}#/main`);
    await page.locator(".report-body").waitFor({ state: "detached" });
  }
  assert.deepEqual(reads, []);
});

test("a queued Report retries three times, then waits for a manual retry or live delivery", async (t) => {
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Queued", status: "working", updatedAt: AT }],
    entries: { main: [] },
  });
  t.after(() => server.close());
  const page = await browser.newPage({ viewport: PHONE });
  t.after(() => page.close());
  let reads = 0;
  await page.route("**/api/tickets/T1/reports/1", (route) => {
    reads++;
    return route.fulfill({ status: 202, json: { result: "queued", retryAfterMs: reads <= 4 ? 1 : 500 } });
  });
  await page.goto(`${server.url}#/report/T1/1`);
  const retry = page.locator(".report-missing button");
  await retry.waitFor();
  assert.equal(reads, 4);
  await page.clock.install({ time: AT });
  await page.clock.pauseAt(AT + 1000);
  const retried = page.waitForResponse("**/api/tickets/T1/reports/1");
  await retry.click();
  await retried;
  server.push("main", [{ id: "r", kind: "report", at: AT, report: { ticketId: "T1", seq: 1, receivedAt: AT, state: "progress", text: "배치 완료" } }]);
  await page.locator(".report-body").filter({ hasText: "배치 완료" }).waitFor();
  await page.clock.fastForward(1000);
  assert.equal(reads, 5);
});

test("only an old Host's unsupported lookup walks history", async (t) => {
  const report = { ticketId: "T1", seq: 1, receivedAt: AT, state: "ready", text: "과거 보고" };
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "History", status: "working", updatedAt: AT }],
    entries: { main: [{ id: "r", kind: "report", at: AT, report }, ...Array.from({ length: 25 }, (_, i) => ({ id: `f${i}`, at: AT + i, kind: "user", text: "later" }))] },
  });
  t.after(() => server.close());
  for (const legacy of [false, true]) {
    const page = await browser.newPage({ viewport: DESKTOP });
    t.after(() => page.close());
    const history: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/history")) history.push(request.url());
    });
    if (legacy) await page.route("**/api/access", (route) => route.fulfill({ json: { state: "off" } }));
    await page.route("**/api/tickets/T1/reports/1", (route) => route.fulfill({ status: 404, json: { message: "no such route" } }));
    await page.goto(`${server.url}#/report/T1/1`);
    if (legacy) await page.locator(".report-body").filter({ hasText: report.text }).waitFor();
    else await page.locator(".report-missing").filter({ hasText: "이 보고가 없습니다" }).waitFor();
    assert.equal(history.length, legacy ? 2 : 0);
  }
});

test("a link to an older Report opened cold reads only that Report, and its follow-up names that Report", async () => {
  const older = { state: "ready", text: "첫 번째 보고: 초안을 올렸습니다.", receivedAt: AT - 10_000, seq: 1 };
  const latest = { state: "ready", text: "두 번째 보고: 최종본을 올렸습니다.", receivedAt: AT, seq: 2 };
  const fillers = Array.from({ length: 80 }, (_, index) => ({ id: `f${index}`, at: AT - 9_000 + index, kind: "assistant", text: `filler ${index}` }));
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "보고서 두 편", status: "completed", updatedAt: AT, latestReport: latest }],
    entries: {
      main: [
        { id: "r1", at: older.receivedAt, kind: "report", text: `[report ticket T1] state: ready\n${older.text}`, report: { ...older, ticketId: "T1" } },
        ...fillers,
        { id: "r2", at: latest.receivedAt, kind: "report", text: `[report ticket T1] state: ready\n${latest.text}`, report: { ...latest, ticketId: "T1" } },
      ],
    },
  });
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/report/T1/1`, DESKTOP);
    try {
      const doc = ".report-page[data-report-view='report:T1:1']";
      // Reload with the Report held at the browser boundary to exercise the always-mounted cold composer.
      let releaseReport!: () => void;
      const reportGate = new Promise<void>((resolve) => { releaseReport = resolve; });
      await page.route("**/api/tickets/T1/reports/1", async (route) => {
        await reportGate;
        await route.continue();
      });
      try {
        await page.reload();
        await page.waitForSelector(`${doc} .report-missing`);
        await page.fill(`${doc} .composer-input`, "초안의 표도 최종본에 넣어 주세요");
        assert.equal(await page.isDisabled(`${doc} .composer-send`), true);
        await page.press(`${doc} .composer-input`, "Enter");
        assert.equal(server.sent.some((each) => each.route === "say"), false);
        assert.equal(await page.inputValue(`${doc} .composer-input`), "초안의 표도 최종본에 넣어 주세요");
      } finally { releaseReport(); }
      await page.waitForSelector(`${doc} .report-body`);
      await page.waitForFunction((selector) => !(document.querySelector(selector) as HTMLButtonElement | null)?.disabled, `${doc} .composer-send`);
      assert.match((await page.textContent(`${doc} .report-body`)) ?? "", /첫 번째 보고/, "the older Report opens directly");
      assert.equal(await page.locator(`${doc} .report-missing`).count(), 0, "and the document no longer says it is loading");

      await page.fill(`${doc} .center-composer .composer-input`, "초안의 표도 최종본에 넣어 주세요");
      await page.press(`${doc} .center-composer .composer-input`, "Enter");
      await page.waitForFunction(() => document.querySelector(".status-line")?.textContent?.startsWith("후속 요청 → Main") === true);
      const says = server.sent.filter((each) => each.route === "say").map((each) => (each.body as { text: string }).text);
      assert.deepEqual(says, ["About Ticket T1, Report #1:\n초안의 표도 최종본에 넣어 주세요"], "Main reads which of the Ticket's two Reports is followed up");
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});
