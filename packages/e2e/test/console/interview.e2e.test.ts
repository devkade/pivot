// Cards stage options; the Ticket composer sends exactly one selected answer, or a normal message after cancellation.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole } from "./page.ts";

const AT = 1_790_000_000_000;
let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: stage a choice, comment in chat, switch to plain question, cancel, and show session usage`, async () => {
    const questions = [{ id: "q1", text: "어느 브랜치로 머지할까요?", blocking: true, askedAt: AT }, { id: "q2", text: "릴리스 노트에 남길 한 줄은?", blocking: false, askedAt: AT }];
    const server = await startConsole({
      tickets: [{ ticketId: "T1", title: "Composer answers", status: "blocked", updatedAt: AT, questions }],
      entries: {
        T1: [
          { id: "a1", at: AT - 1, kind: "assistant", text: "선택한 답과 의견을 아래 채팅에서 보내 주세요.", model: "test/model", thinkingLevel: "medium", usage: { input: 2, output: 232, cacheRead: 221_000, cacheWrite: 1_900, totalTokens: 223_134, cost: 0.064 } },
          { id: "r1", at: AT, kind: "report", text: "Report: Merge 전 확인", report: { ticketId: "T1", state: "blocked", text: "Merge 전 확인", receivedAt: AT, interview: { messages: [
            { version: "1.0", createSurface: { surfaceId: "interview:T1:1", catalogId: "https://example.org/pivot/catalogs/interview/v1" } },
            { version: "1.0", updateComponents: { surfaceId: "interview:T1:1", components: [
              { id: "root", component: "Interview", title: "Merge 전 확인", children: ["q1", "q2", "submit"] },
              { id: "q1", component: "Question", questionId: "q1", kind: "choice", text: questions[0].text, options: [{ key: "a", label: "main", result: "즉시 배포" }, { key: "b", label: "release/0.4", result: "안정 버전 유지", recommended: true }], required: true },
              { id: "q2", component: "Question", questionId: "q2", kind: "text", text: questions[1].text },
              { id: "submit", component: "Submit", label: "답변 보내기", enabled: false },
            ] } },
            { version: "1.0", updateDataModel: { surfaceId: "interview:T1:1", path: "/", value: {} } },
          ] } } },
        ],
        main: [{ id: "m1", at: AT, kind: "assistant", text: "Main usage differs", model: "test/model", usage: { input: 999, output: 7, cacheRead: 0, cacheWrite: 0, totalTokens: 1006, cost: 1 } }],
      },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        await page.route("**/api/agents?**", (route) => route.fulfill({ json: {
          settings: { model: { provider: "test", model: "model" }, thinkingLevel: "medium" },
          catalogue: { items: [{ provider: "test", model: "model", contextWindow: 1_000_000, thinkingLevels: ["low", "medium", "high"], cost: { input: 1, output: 2 } }] },
        } }));
        await page.reload();
        const requests: { clientMessageId: string }[] = [];
        page.on("request", (request) => {
          if (request.method() === "POST" && new URL(request.url()).pathname === "/api/answer") requests.push(request.postDataJSON());
        });
        const composer = '.composer[data-view="ticket:T1"]';
        const input = `${composer} .composer-input`;
        await page.waitForSelector('[data-interview-option="b"] input');
        assert.equal(await page.locator('.interview-form textarea, .interview-form input:not([type="radio"]), .interview-form button').count(), 0);
        await page.focus('[data-interview-question="q2"]');
        assert.equal(await page.locator(`${composer} .composer-answer, ${composer} .answer-target, ${composer} .answer-cancel`).count(), 0, "the composer has no answering banner, question picker, or cancel row");
        await page.check('[data-interview-option="b"] input');
        assert.equal(server.sent.length, 0, "switching questions and selecting never sends");
        await page.focus('[data-interview-question="q2"]');
        await page.focus('[data-interview-question="q1"]');
        await page.fill(input, "안정 버전으로 진행해 주세요.");
        await page.waitForSelector('.center-composer > .usage:visible');
        const usage = await page.textContent('.center-composer > .usage');
        assert.match(usage ?? "", /↑2 ↓232 R221k W1\.9k.*적중률 99\.15%.*\$0\.064/);
        assert.doesNotMatch(usage ?? "", /↑999/);
        assert.match(usage ?? "", /22\.3%\/1\.0M/);
        const positions = await page.locator(`${composer} .composer-foot`).evaluate((foot) => [".composer-recipient", ".model-toggle", ".thinking-toggle"].map((selector) => foot.querySelector(selector)!.getBoundingClientRect().left));
        assert.ok(positions[0]! < positions[1]! && positions[1]! < positions[2]!, "footer is recipient, model, thinking");
        assert.equal(await page.locator(`${composer} .composer-to`).count(), 0);
        if (process.env.PIVOT_CONSOLE_SHOTS) {
          await mkdir(".scratch/composer-answers", { recursive: true });
          await page.screenshot({ path: `.scratch/composer-answers/${name}-choice.png` });
        }
        server.answer.failNext();
        await page.press(input, "Enter");
        await page.waitForFunction(() => !!document.querySelector('.composer[data-view="ticket:T1"] .composer-error')?.textContent);
        assert.equal(await page.inputValue(input), "안정 버전으로 진행해 주세요.", "a failure keeps the comment");
        assert.equal(await page.isChecked('[data-interview-option="b"] input'), true, "and the staged choice");
        await page.click(`${composer} .composer-send`);
        await page.waitForFunction(() => document.querySelector('[data-interview-question="q1"]')?.textContent?.includes("답변함"));
        const answers = () => server.sent.filter((each) => each.route === "answer" && !(each.body as { failed?: boolean }).failed).map((each) => each.body as { answers: string[]; trigger: { text: string } });
        assert.equal(requests[0]?.clientMessageId, requests[1]?.clientMessageId, "retry keeps its answer request id");
        assert.deepEqual(answers()[0]?.answers, ["q1"]);
        assert.equal(answers()[0]?.trigger.text, "선택: release/0.4 / 추가 의견: 안정 버전으로 진행해 주세요.");
        assert.equal(await page.inputValue(input), "");
        await page.focus('[data-interview-question="q2"]');
        await page.fill(input, "채팅에서 바로 질문에 답할 수 있습니다.");
        if (process.env.PIVOT_CONSOLE_SHOTS) await page.screenshot({ path: `.scratch/composer-answers/${name}-plain.png` });
        await page.selectOption(`${composer} .recipient-select`, "ticket-message");
        await page.click(`${composer} .composer-send`);
        await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.composer[data-view="ticket:T1"] textarea')?.value === "");
        assert.equal(answers().length, 1, "cancel sends normal chat, not an answer");
        assert.equal(server.sent.at(-1)?.route, "deliver");
        await page.selectOption(`${composer} .recipient-select`, "ticket");
        await page.fill(input, "새 답변 흐름");
        await page.click(`${composer} .composer-send`);
        await page.waitForSelector('.interview-card[data-interview-state="sent"]');
        assert.deepEqual(answers()[1]?.answers, ["q2"]);
        assert.equal(answers()[1]?.trigger.text, "새 답변 흐름");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      } finally { await context.close(); }
    } finally { await server.close(); }
  });
}
