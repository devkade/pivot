// An Interview's card in the built page against the real host: picking an option with the keyboard sends one answer to
// the core for that question id, free text answers the same way, an invalid draft keeps submit off with its reason, a
// failed send keeps the answer and retries the same request, and a surface outside the catalog falls back whole.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";

const AT = 1_790_000_000_000;
const TICKET = ".conv[data-view='ticket:T1']";
const CATALOG = "https://example.org/pivot/catalogs/interview/v1";

let browser: Browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

const surface = (id: string, questions: Record<string, unknown>, components: readonly Record<string, unknown>[]) => ({
  messages: [
    { version: "1.0", createSurface: { surfaceId: id, catalogId: CATALOG } },
    { version: "1.0", updateComponents: { surfaceId: id, components } },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId: id,
        path: "/",
        value: {
          content: { title: "Merge 전 확인", questions },
          records: { ticketId: "T1", state: "blocked", askedAt: AT, readAt: AT },
          draft: Object.fromEntries(Object.keys(questions).map((key) => [key, ""])),
          state: { ...Object.fromEntries(Object.keys(questions).map((key) => [key, { state: "open" }])), canSubmit: false },
        },
      },
    },
  ],
});

const choice = surface(
  "interview:T1:1",
  {
    q7: {
      text: "어느 브랜치로 머지할까요?",
      options: [
        { key: "a", label: "main", result: "즉시 배포" },
        { key: "b", label: "release/0.4", result: "안정 버전 유지", recommended: true },
      ],
    },
  },
  [
    { id: "root", component: "Interview", title: { "@path": "/content/title" }, children: ["q7", "submit"] },
    {
      id: "q7",
      component: "Question",
      questionId: "q7",
      kind: "choice",
      text: { "@path": "/content/questions/q7/text" },
      options: { "@path": "/content/questions/q7/options" },
      selection: { "@path": "/draft/q7" },
      state: { "@path": "/state/q7/state" },
      blocking: true,
      required: true,
      recommended: "b",
    },
    { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
  ],
);

const free = surface(
  "interview:T1:2",
  { q8: { text: "릴리스 노트에 남길 한 줄은?", input: "long" } },
  [
    { id: "root", component: "Interview", children: ["q8", "submit"] },
    { id: "q8", component: "Question", questionId: "q8", kind: "text", text: { "@path": "/content/questions/q8/text" }, value: { "@path": "/draft/q8" }, state: { "@path": "/state/q8/state" }, input: "long", required: true },
    { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
  ],
);

const waiting = surface(
  "interview:T1:3",
  { q9: { text: "배포할까요?", options: [{ key: "y", label: "yes", result: "배포" }, { key: "n", label: "no", result: "보류" }] } },
  [
    { id: "root", component: "Interview", children: ["q9", "submit"] },
    {
      id: "q9",
      component: "Question",
      questionId: "q9",
      kind: "choice",
      text: { "@path": "/content/questions/q9/text" },
      options: { "@path": "/content/questions/q9/options" },
      selection: { "@path": "/draft/q9" },
      state: { "@path": "/state/q9/state" },
      required: true,
    },
    { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
  ],
);

const mixed = surface(
  "interview:T1:5",
  {
    q7: {
      text: "어느 브랜치로 머지할까요?",
      options: [
        { key: "a", label: "main", result: "즉시 배포" },
        { key: "b", label: "release/0.4", result: "안정 버전 유지", recommended: true },
      ],
    },
    q11: { text: "남길 메모는?" },
  },
  [
    { id: "root", component: "Interview", children: ["q7", "q11", "submit"] },
    {
      id: "q7",
      component: "Question",
      questionId: "q7",
      kind: "choice",
      text: { "@path": "/content/questions/q7/text" },
      options: { "@path": "/content/questions/q7/options" },
      selection: { "@path": "/draft/q7" },
      state: { "@path": "/state/q7/state" },
      required: true,
    },
    { id: "q11", component: "Question", questionId: "q11", kind: "text", text: { "@path": "/content/questions/q11/text" }, value: { "@path": "/draft/q11" }, state: { "@path": "/state/q11/state" } },
    { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
  ],
);

const edited = surface(
  "interview:T1:6",
  { q12: { text: "어느 쪽으로 갈까요?", options: [{ key: "keep", label: "그대로", result: "유지" }, { key: "change", label: "바꿔서", result: "다시" }] } },
  [
    { id: "root", component: "Interview", children: ["q12", "submit"] },
    {
      id: "q12",
      component: "Question",
      questionId: "q12",
      kind: "choice",
      text: { "@path": "/content/questions/q12/text" },
      options: { "@path": "/content/questions/q12/options" },
      selection: { "@path": "/draft/q12" },
      state: { "@path": "/state/q12/state" },
      required: true,
    },
    { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
  ],
);

const broken = surface(
  "interview:T1:4",
  { q7: { text: "어느 브랜치로 머지할까요?" } },
  [
    { id: "root", component: "Interview", children: ["q7", "mystery"] },
    { id: "q7", component: "Question", questionId: "q7", kind: "text", text: { "@path": "/content/questions/q7/text" } },
    { id: "mystery", component: "Mystery", text: "not in this catalog" },
  ],
);

const report = (id: string, text: string, asked: unknown, receivedAt: number) => ({
  id,
  at: receivedAt,
  kind: "report",
  text: `Report: ${text}`,
  report: { state: "blocked", text, ticketId: "T1", interview: asked, receivedAt },
});

const viewports: readonly { viewport: Viewport; name: string }[] = [
  { viewport: DESKTOP, name: "desktop" },
  { viewport: PHONE, name: "phone" },
];

for (const { viewport, name } of viewports) {
  test(`${name} (${viewport.width}px): a question is answered by picking an option, free text, and a failed send retries`, async () => {
    const server = await startConsole({
      tickets: [
        {
          ticketId: "T1",
          title: "Ask the person",
          status: "blocked",
          updatedAt: AT,
          questions: [
            { id: "q7", text: "어느 브랜치로 머지할까요?", blocking: true, askedAt: AT },
            { id: "q8", text: "릴리스 노트에 남길 한 줄은?", blocking: true, askedAt: AT },
            { id: "q9", text: "배포할까요?", blocking: true, askedAt: AT },
            { id: "q11", text: "남길 메모는?", blocking: false, askedAt: AT },
            { id: "q12", text: "어느 쪽으로 갈까요?", blocking: true, askedAt: AT },
          ],
        },
      ],
      entries: {
        T1: [report("r1", "Choice.", choice, AT), report("r2", "Free.", free, AT + 1), report("r3", "Waiting.", waiting, AT + 2), report("r4", "Broken.", broken, AT + 3), report("r5", "Mixed.", mixed, AT + 4), report("r6", "Edited.", edited, AT + 5)],
      },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        const first = `${TICKET} .row.report[data-row-key="r1"]`;
        await page.waitForSelector(`${first} .interview-form`);
        const text = (await page.textContent(first)) ?? "";
        for (const part of ["Merge 전 확인", "어느 브랜치로 머지할까요?", "main", "즉시 배포", "release/0.4", "안정 버전 유지", "추천", "필수", "필수 질문에 답해 주세요"]) {
          assert.match(text, new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `the card draws ${part}`);
        }
        const send = page.locator(`${first} button[type="submit"]`);
        assert.equal(await send.isDisabled(), true, "nothing chosen leaves submit off");

        // Keyboard only: arrow moves to the recommended second option, Enter sends it.
        await page.locator(`${first} input[type="radio"][value="a"]`).focus();
        await page.keyboard.press("ArrowRight");
        assert.equal(await page.locator(`${first} [data-interview-option="b"]`).getAttribute("data-selected"), "1");
        assert.equal(await send.isDisabled(), false);
        await page.locator(`${first} input.interview-text`).fill("추가 확인 후");
        await page.keyboard.press("Enter");
        await page.waitForSelector(`${first} [data-interview-state="sent"]`);
        const sentChoice = server.sent.filter((each) => each.route === "answer");
        assert.equal(sentChoice.length, 1, "one answer request, no chat message");
        const choiceBody = sentChoice[0]!.body as { answers: readonly string[]; trigger: { text: string } };
        assert.deepEqual(choiceBody.answers, ["q7"], "the question id reaches the core");
        assert.equal(choiceBody.trigger.text, "선택: release/0.4 / 추가 의견: 추가 확인 후", "the chosen label is what the Executor reads");
        assert.match((await page.textContent(first)) ?? "", /답변함/);
        assert.equal(await page.evaluate(() => document.activeElement?.className.includes("interview-form") ?? false), true, "focus returns to the card");

        // The Ticket's open list no longer names q7, so the card reads answered after its refresh too.
        await page.waitForSelector(`${first} [data-interview-question="q7"] .interview-chip`);

        const second = `${TICKET} .row.report[data-row-key="r2"]`;
        await page.locator(`${second} textarea`).fill("한 줄 메모");
        await page.locator(`${second} button[type="submit"]`).click();
        await page.waitForSelector(`${second} [data-interview-state="sent"]`);
        const sentFree = server.sent.filter((each) => each.route === "answer");
        const freeBody = sentFree.at(-1)!.body as { answers: readonly string[]; trigger: { text: string } };
        assert.deepEqual(freeBody.answers, ["q8"]);
        assert.equal(freeBody.trigger.text, "한 줄 메모", "the typed words are what the Executor reads");
        assert.match((await page.textContent(second)) ?? "", /답변함/);

        const third = `${TICKET} .row.report[data-row-key="r3"]`;
        assert.equal(await page.locator(`${third} button[type="submit"]`).isDisabled(), true);
        assert.match((await page.textContent(third)) ?? "", /필수 질문에 답해 주세요: 배포할까요\?/);

        // A lost response keeps the choice and retries the same request id; the core's dedupe records one answer.
        const before = server.sent.filter((each) => each.route === "answer").length;
        server.answer.loseNext();
        await page.locator(`${third} input[type="radio"][value="y"]`).click();
        await page.locator(`${third} button[type="submit"]`).click();
        await page.waitForSelector(`${third} .interview-failed`);
        assert.match((await page.textContent(third)) ?? "", /보내지 못했습니다/);
        assert.equal(await page.locator(`${third} [data-interview-option="y"]`).getAttribute("data-selected"), "1", "the choice is still shown");
        await page.locator(`${third} .interview-failed button`).click();
        await page.waitForSelector(`${third} [data-interview-state="sent"]`);
        const attempts = server.sent
          .filter((each) => each.route === "answer")
          .slice(before)
          .map((each) => each.body as { trigger: { triggerId: string }; duplicate?: boolean });
        assert.equal(attempts.length, 2, "the retry is a second request");
        assert.equal(attempts[0]!.trigger.triggerId, attempts[1]!.trigger.triggerId, "the retry reuses the submission id recorded before the send");
        assert.equal(attempts[0]!.duplicate, undefined, "the lost response recorded the answer");
        assert.equal(attempts[1]!.duplicate, true, "the retry is a duplicate, not a second answer");

        // A required question closed elsewhere does not block this card; the question still open stays editable.
        const fifth = `${TICKET} .row.report[data-row-key="r5"]`;
        await page.waitForSelector(`${fifth} .interview-form`);
        const mixedText = (await page.textContent(fifth)) ?? "";
        assert.match(mixedText, /답변함/, "q7, answered by the first card, reads answered here");
        assert.doesNotMatch(mixedText, /필수 질문에 답해 주세요: 어느 브랜치로/, "a closed required question never blocks");
        assert.equal(await page.locator(`${fifth} button[type="submit"]`).isDisabled(), true, "the open question still needs an answer");
        await page.locator(`${fifth} input.interview-text`).fill("메모");
        await page.locator(`${fifth} button[type="submit"]`).click();
        await page.waitForSelector(`${fifth} [data-interview-state="sent"]`);
        const mixedBody = server.sent.filter((each) => each.route === "answer").at(-1)!.body as { answers: readonly string[]; trigger: { text: string } };
        assert.deepEqual(mixedBody.answers, ["q11"], "only the open question is answered");
        assert.equal(mixedBody.trigger.text, "메모");

        // Editing a failed draft turns the retry into a fresh submit: the failed request is never resent, and the new
        // answer names a new trigger id.
        const sixth = `${TICKET} .row.report[data-row-key="r6"]`;
        await page.waitForSelector(`${sixth} .interview-form`);
        server.answer.failNext();
        await page.locator(`${sixth} input[type="radio"][value="keep"]`).click();
        await page.locator(`${sixth} button[type="submit"]`).click();
        await page.waitForSelector(`${sixth} .interview-failed`);
        const failedBody = server.sent.filter((each) => each.route === "answer").at(-1)!.body as { failed?: boolean; trigger: { triggerId: string; text: string } };
        assert.equal(failedBody.failed, true);
        assert.equal(failedBody.trigger.text, "선택: 그대로", "the failed request carried the first choice");

        await page.locator(`${sixth} input.interview-text`).fill("다른 방향 제안");
        await page.locator(`${sixth} input[type="radio"][value=""]`).click();
        assert.equal(await page.locator(`${sixth} .interview-failed`).count(), 0, "editing clears the failure and its retry");
        await page.locator(`${sixth} button[type="submit"]`).click();
        await page.waitForSelector(`${sixth} [data-interview-state="sent"]`);
        const editedBody = server.sent.filter((each) => each.route === "answer").at(-1)!.body as { failed?: boolean; trigger: { triggerId: string; text: string } };
        assert.equal(editedBody.failed, undefined);
        assert.equal(editedBody.trigger.text, "선택: 선택 안함 / 추가 의견: 다른 방향 제안", "the edited draft is what is sent");
        assert.notEqual(editedBody.trigger.triggerId, failedBody.trigger.triggerId, "a changed draft is a new submission, not the old retry");

        // A surface outside the catalog falls back whole, with the existing note and none of its questions.
        const fourth = `${TICKET} .row.report[data-row-key="r4"]`;
        await page.waitForSelector(`${fourth} .interview-form`);
        const brokenText = (await page.textContent(fourth)) ?? "";
        assert.match(brokenText, /구조화된 부분을 표시할 수 없습니다\./);
        assert.doesNotMatch(brokenText, /어느 브랜치로 머지할까요\?/, "the unreadable surface is not half-drawn");
        // The row still shows its own summary; only the interview card is dropped.
        assert.match(brokenText, /Broken\./);
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
    }
  });
}

for (const [name, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", PHONE]] as const) {
  for (const kind of ["choice", "text"] as const) {
    test(`${name}: a folded Inbox question opens its answer surface beyond Main's loaded history (${kind})`, async () => {
      const choiceUpdate = choice.messages.find((message) => message.updateComponents !== undefined);
      assert.ok(choiceUpdate?.updateComponents);
      const asked = kind === "choice" ? surface("interview:T1:1", { q7: { text: "어느 브랜치로 머지할까요?", options: [
        { key: "a", label: "main", result: "즉시 배포" },
        { key: "b", label: "release/0.4", result: "안정 버전 유지", recommended: true, preview: { type: "tree", lines: ["release/0.4", "└─ staged changes"] } },
      ] } }, choiceUpdate.updateComponents.components) : free;
      const id = kind === "choice" ? "q7" : "q8";
      const seq = kind === "choice" ? 1 : 2;
      const text = kind === "choice" ? "어느 브랜치로 머지할까요?" : "릴리스 노트에 남길 한 줄은?";
      const server = await startConsole({
        tickets: [{ ticketId: "T1", displayId: "T-11", title: "릴리스 브랜치 선택", status: "blocked", updatedAt: AT, questions: [{ id, text, blocking: true, askedAt: AT, reportSeq: seq }] }],
        entries: { main: [
          { id: "old-question", at: AT, kind: "report", text: "A decision is needed", report: { ticketId: "T1", state: "blocked", text: "선택하거나 직접 답변을 입력해 주세요.", seq, receivedAt: AT, interview: asked } },
          ...Array.from({ length: 80 }, (_, index) => ({ id: `later-${index}`, at: AT + index + 1, kind: "assistant", text: `later message ${index}` })),
        ] },
      });
      const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport, { colorScheme: "light" });
      try {
        if (name === "phone") await page.click(".drawer-left-toggle");
        const group = page.locator('.inbox-ticket-group[data-inbox-ticket="T1"]');
        await group.locator(".inbox-ticket-toggle").click();
        const question = group.locator(".inbox-question-preview");
        assert.match((await question.textContent()) ?? "", new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
        const dir = process.env.PIVOT_QUESTION_SCREENSHOT_DIR;
        const shot = async (stage: string) => {
          if (dir === undefined) return;
          const { mkdir } = await import("node:fs/promises");
          const { join } = await import("node:path");
          await mkdir(dir, { recursive: true });
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          await page.screenshot({ path: join(dir, `question-${kind}-${name}-${stage}.png`), animations: "disabled", scale: "css" });
        };
        await shot("inbox");
        await question.click();
        await page.locator(".report-question").waitFor();
        assert.equal(new URL(page.url()).hash, `#/report/T1/${seq}`, "the question opens its Report, never only the Ticket session");
        assert.match((await page.locator(".report-question").textContent()) ?? "", new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
        if (kind === "choice") {
          assert.match((await page.locator(".report-question").textContent()) ?? "", /staged changes/);
          await page.locator('.report-question [data-interview-option=""]').click();
          await page.locator(`[data-interview-text="${id}"]`).fill("다른 브랜치를 제안합니다");
        } else {
          await page.locator(`[data-interview-text="${id}"]`).fill("릴리스 안정성 개선");
        }
        await shot("answer");
        await page.locator(".answer-send").click();
        await page.locator(".report-sent").waitFor();
        const body = server.sent.find((item) => item.route === "answer")?.body as { answers: string[]; trigger: { text: string } } | undefined;
        assert.deepEqual(body?.answers, [id]);
        assert.equal(body?.trigger.text, kind === "choice" ? "선택: 선택 안함 / 추가 의견: 다른 브랜치를 제안합니다" : "릴리스 안정성 개선");
        assert.equal(server.sent.some((item) => item.route === "say"), false);
      } finally {
        await context.close();
        await server.close();
      }
    });
  }
}

// The owner asked for these shots at 1440 (light and dark) and 390 (PIVOT_INTERVIEW_SCREENSHOT_DIR): the question card
// is what a person answers without opening Main.
test("the Interview card's screenshots at 1440 light and dark and 390", async () => {
  const dir = process.env.PIVOT_INTERVIEW_SCREENSHOT_DIR;
  if (dir === undefined) return;
  const { mkdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Ask the person", status: "blocked", updatedAt: AT, questions: [{ id: "q7", text: "어느 브랜치로 머지할까요?", blocking: true, askedAt: AT }] }],
    entries: { T1: [report("r1", "Choice.", choice, AT)] },
  });
  try {
    for (const [name, viewport, media] of [
      ["interview-light-1440", { width: 1440, height: 900 }, { colorScheme: "light" as const }],
      ["interview-dark-1440", { width: 1440, height: 900 }, { colorScheme: "dark" as const }],
      ["interview-light-390", PHONE, { colorScheme: "light" as const }],
    ] as const) {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, media);
      try {
        await page.waitForSelector(`${TICKET} .row.report[data-row-key="r1"] .interview-form`);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await mkdir(dir, { recursive: true });
        await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
      } finally {
        await context.close();
      }
    }
  } finally {
    await server.close();
  }
});
