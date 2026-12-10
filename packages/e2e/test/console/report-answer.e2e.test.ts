// A question Report is answered from its own document (v29p): the options sit in the document under the 읽음 ≠ 답변
// gate, a question without options takes its own typed answer there, and the one composer below sends them with an
// optional note to the Executor. A send closes only what it answered; the Report leaves the Inbox quietly once nothing
// is left. A result Report's follow-up tells Main which of the Ticket's Reports it follows up, and a document opened
// cold reads Main back until its Report is in. The page and host routes are real; the core is the console fake, with
// the Reports in Main as production puts them.
import assert from "node:assert/strict";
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

type Option = { readonly key: string; readonly label: string; readonly result: string };
type Question = { readonly id: string; readonly text: string; readonly required: boolean; readonly options?: readonly Option[] };

const SCOPE: Question = {
  id: "q1",
  text: "74건만 볼까요, 전체 142건을 쓸까요?",
  required: true,
  options: [
    { key: "a", label: "2024년 이후 74건", result: "최신 구조만 본문에" },
    { key: "b", label: "전체 142건", result: "연도별로 묶어 본문에 모두" },
  ],
};
const SINCE: Question = { id: "q2", text: "어느 해부터 셀까요?", required: true };
const FORMAT: Question = {
  id: "q2",
  text: "표로 낼까요, 글로 낼까요?",
  required: false,
  options: [
    { key: "t", label: "표", result: "연도별 표 한 장" },
    { key: "p", label: "글", result: "연도마다 한 문단" },
  ],
};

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
function asking(questions: readonly Question[]) {
  return startConsole({
    tickets: [
      {
        ticketId: "T1",
        title: "공개 자료 조사",
        status: "blocked",
        updatedAt: AT,
        latestReport: ASK,
        questions: questions.map((question) => ({ id: question.id, text: question.text, blocking: true, askedAt: AT })),
      },
    ],
    entries: {
      main: [{ id: "r1", at: AT, kind: "report", text: `[report ticket T1] state: blocked\n${ASK.text}`, report: { ...ASK, ticketId: "T1", interview: interviewOf(questions) } }],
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
  test(`${name}: a question Report is answered from its document, to the Executor only, and handled quietly`, async () => {
    const server = await asking([SCOPE]);
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/report/T1/3`, viewport);
      const handles = handlesOf(page);
      try {
        await page.waitForSelector(`${DOC} .report-question[data-interview-question="q1"]`);
        assert.match((await page.textContent(`${DOC} .report-gate`)) ?? "", /읽음 ≠ 답변/);
        assert.match((await page.textContent(`${DOC} .report-question`)) ?? "", /질문 1 \/ 1/);
        assert.equal(await page.locator(`${DOC} .interview-card`).count(), 0, "the document draws its own question, not the old card");
        assert.equal(await page.locator(".location-bar .report-handle").count(), 0, "a question cannot be closed by 확인함");

        const send = page.locator(`${DOC} .answer-send`);
        assert.equal(await send.isDisabled(), true, "nothing picked leaves send off");
        await page.click(`${DOC} [data-interview-option="b"]`);
        assert.match((await page.textContent(`${DOC} .answer-picked`)) ?? "", /고른 답 · 전체 142건/);
        await page.fill(`${DOC} .answer-note`, "부록에는 연도별로 묶어 주세요.");
        await send.click();

        await page.waitForSelector(`${DOC} .report-sent`);
        assert.match((await page.textContent(`${DOC} .report-sent`)) ?? "", /전달됨.*T-1 Executor · 선택: 전체 142건/);
        const answers = answerBodies(server.sent);
        assert.equal(answers.length, 1, "one answer request");
        assert.deepEqual(answers[0]!.answers, ["q1"], "the question id reaches the core");
        assert.equal(answers[0]!.trigger.text, "선택: 전체 142건 / 추가 의견: 부록에는 연도별로 묶어 주세요.", "the picked label and the note are what the Executor reads");
        assert.equal(server.sent.some((each) => each.route === "say"), false, "nothing goes to Main");
        await page.waitForFunction(() => document.querySelector(".status-line")?.textContent === "답변 → T-1 Executor · Main에 확인 알림 없음");
        assert.deepEqual(handles.at(-1), { how: "read", report: { seq: 3, receivedAt: AT } }, "the Report is handled quietly");
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
    }
  });
}

test("a Report choice can be declined with a per-question comment", async () => {
  const server = await asking([SCOPE]);
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/report/T1/3`, PHONE);
    try {
      await page.waitForSelector(`${DOC} [data-interview-option=""]`);
      await page.fill(`${DOC} [data-interview-text="q1"]`, "다른 범위를 제안합니다");
      await page.click(`${DOC} [data-interview-option=""]`);
      await page.locator(`${DOC} .answer-send`).click();
      await page.waitForSelector(`${DOC} .report-sent`);
      assert.equal(answerBodies(server.sent)[0]!.trigger.text, "선택: 선택 안함 / 추가 의견: 다른 범위를 제안합니다");
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});

test("a question with options and one without each take their own answer, and the note joins the last of them", async () => {
  const server = await asking([SCOPE, SINCE]);
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/report/T1/3`, DESKTOP);
    try {
      await page.waitForSelector(`${DOC} [data-interview-text="q2"]`);
      const send = page.locator(`${DOC} .answer-send`);
      await page.click(`${DOC} [data-interview-option="b"]`);
      assert.equal(await send.isDisabled(), true, "the typed question is required and still empty");
      await page.fill(`${DOC} .answer-note`, "부록은 따로 주세요.");
      assert.equal(await send.isDisabled(), true, "the note is not the typed question's answer");
      await page.fill(`${DOC} [data-interview-text="q2"]`, "2019년부터");
      await send.click();

      await page.waitForSelector(`${DOC} .report-sent`);
      const answers = answerBodies(server.sent);
      assert.equal(answers.length, 1);
      assert.deepEqual(answers[0]!.answers, ["q1", "q2"], "both questions are answered in one send");
      assert.equal(answers[0]!.trigger.text, "- 선택: 전체 142건\n- 2019년부터 / 추가 의견: 부록은 따로 주세요.", "each its own answer, the note on the last");
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});

test("answering one of two questions closes that one; the other is still answered in the document, then it is done", async () => {
  const server = await asking([SCOPE, { ...FORMAT }].map((question) => ({ ...question, required: false })));
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/report/T1/3`, DESKTOP);
    const handles = handlesOf(page);
    try {
      await page.waitForSelector(`${DOC} .report-question[data-interview-question="q2"]`);
      await page.click(`${DOC} [data-interview-option="b"]`);
      await page.click(`${DOC} .answer-send`);
      await page.waitForFunction(() => document.querySelector(".status-line")?.textContent === "답변 → T-1 Executor · 남은 질문 1개");
      assert.deepEqual(answerBodies(server.sent).map((body) => body.answers), [["q1"]], "only the answered question is sent");
      assert.match((await page.textContent(`${DOC} [data-interview-question="q1"]`)) ?? "", /답함/, "the answered question closes");
      assert.equal(await page.locator(`${DOC} [data-interview-question="q2"] input[value="t"]`).isDisabled(), false, "the other stays open");
      assert.equal(await page.locator(`${DOC} .report-sent`).count(), 0, "the composer stays for what is left");
      assert.deepEqual(handles, [], "the Report still waits on a question, so it is not handled");

      await page.click(`${DOC} [data-interview-option="t"]`);
      assert.equal(await page.locator(`${DOC} .answer-send`).isDisabled(), false);
      await page.click(`${DOC} .answer-send`);
      await page.waitForSelector(`${DOC} .report-sent`);
      assert.deepEqual(answerBodies(server.sent).map((body) => body.answers), [["q1"], ["q2"]], "the second send carries only the rest");
      assert.deepEqual(handles.at(-1), { how: "read", report: { seq: 3, receivedAt: AT } }, "nothing is left, so the Report is handled quietly");
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});

test("a link to an older Report opened cold reads Main back until the Report is in, and its follow-up names that Report", async () => {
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
      await page.waitForSelector(`${doc} .report-body`);
      assert.match((await page.textContent(`${doc} .report-body`)) ?? "", /첫 번째 보고/, "the older Report is read back from Main's history");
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
