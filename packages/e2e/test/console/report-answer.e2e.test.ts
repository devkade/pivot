// A question Report is answered from its own document (v29p): the options sit in the document under the 읽음 ≠ 답변
// gate, and the one composer below sends the picked label with an optional note to the Executor, then handles the
// Report quietly. Nothing goes to Main, the document says it was delivered, and the toast says Main hears nothing. The
// page and host routes are real; the core is the console fake, with the Report in Main as production puts it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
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

const interview = {
  messages: [
    { version: "1.0", createSurface: { surfaceId: "interview:T1:3", catalogId: CATALOG } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "interview:T1:3",
        components: [
          { id: "root", component: "Interview", title: { "@path": "/content/title" }, children: ["q1", "submit"] },
          { id: "q1", component: "Question", questionId: "q1", kind: "choice", text: { "@path": "/content/questions/q1/text" }, options: { "@path": "/content/questions/q1/options" }, selection: { "@path": "/draft/q1" }, state: { "@path": "/state/q1/state" }, blocking: true, required: true, recommended: "a" },
          { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
        ],
      },
    },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId: "interview:T1:3",
        path: "/",
        value: {
          content: {
            title: "본문에 사용할 자료 범위",
            questions: {
              q1: {
                text: "74건만 볼까요, 전체 142건을 쓸까요?",
                options: [
                  { key: "a", label: "2024년 이후 74건", result: "최신 구조만 본문에", recommended: true },
                  { key: "b", label: "전체 142건", result: "연도별로 묶어 본문에 모두" },
                ],
              },
            },
          },
          records: { ticketId: "T1", state: "blocked", askedAt: AT, readAt: AT },
          draft: { q1: "" },
          state: { q1: { state: "open" }, canSubmit: false },
        },
      },
    },
  ],
};

const ASK = { state: "blocked", text: "공개 자료 142건을 모았습니다. 범위를 정해 주세요.", receivedAt: AT, seq: 3 };

const viewports: readonly { viewport: Viewport; name: string }[] = [
  { viewport: DESKTOP, name: "desktop" },
  { viewport: PHONE, name: "phone" },
];

for (const { viewport, name } of viewports) {
  test(`${name}: a question Report is answered from its document, to the Executor only, and handled quietly`, async () => {
    const server = await startConsole({
      tickets: [
        { ticketId: "T1", title: "공개 자료 조사", status: "blocked", updatedAt: AT, latestReport: ASK, questions: [{ id: "q1", text: "74건만 볼까요, 전체 142건을 쓸까요?", blocking: true, askedAt: AT }] },
      ],
      entries: {
        main: [{ id: "r1", at: AT, kind: "report", text: `[report ticket T1] state: blocked\n${ASK.text}`, report: { ...ASK, ticketId: "T1", interview } }],
      },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/report/T1/3`, viewport);
      const handles: unknown[] = [];
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().includes("/api/inbox/T1/handle")) handles.push(request.postDataJSON());
      });
      try {
        const doc = ".report-page[data-report-view='report:T1:3']";
        await page.waitForSelector(`${doc} .report-question[data-interview-question="q1"]`);
        assert.match((await page.textContent(`${doc} .report-gate`)) ?? "", /읽음 ≠ 답변/);
        assert.match((await page.textContent(`${doc} .report-question`)) ?? "", /질문 1 \/ 1/);
        assert.equal(await page.locator(`${doc} .interview-card`).count(), 0, "the document draws its own question, not the old card");
        assert.equal(await page.locator(".location-bar .report-handle").count(), 0, "a question cannot be closed by 확인함");

        const send = page.locator(`${doc} .answer-send`);
        assert.equal(await send.isDisabled(), true, "nothing picked leaves send off");
        await page.click(`${doc} [data-interview-option="b"]`);
        assert.match((await page.textContent(`${doc} .answer-picked`)) ?? "", /고른 답 · 전체 142건/);
        await page.fill(`${doc} .answer-note`, "부록에는 연도별로 묶어 주세요.");
        await send.click();

        await page.waitForSelector(`${doc} .report-sent`);
        assert.match((await page.textContent(`${doc} .report-sent`)) ?? "", /전달됨.*T1 Executor · 전체 142건/);
        const answers = server.sent.filter((each) => each.route === "answer");
        assert.equal(answers.length, 1, "one answer request");
        const body = answers[0]!.body as { answers: readonly string[]; trigger: { text: string } };
        assert.deepEqual(body.answers, ["q1"], "the question id reaches the core");
        assert.equal(body.trigger.text, "전체 142건 · 부록에는 연도별로 묶어 주세요.", "the picked label and the note are what the Executor reads");
        assert.equal(server.sent.some((each) => each.route === "say"), false, "nothing goes to Main");
        await page.waitForFunction(() => document.querySelector(".status-line")?.textContent === "답변 → T1 Executor · Main에 확인 알림 없음");
        assert.deepEqual(handles.at(-1), { how: "read", report: { seq: 3, receivedAt: AT } }, "the Report is handled quietly");
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
    }
  });
}
