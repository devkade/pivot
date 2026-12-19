// #306: Main's questions draw as Question Report cards in the transcript (one card per record id, with choices, numbered
// options, free-text answers and their answer state), while each Ticket's open question stays in the waiting list.
// Answering a Main card sends the answer with the question's id and the card closes when the record does. Checked at
// 1440 and 390.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { type FakeEntry, launchBrowser, MAIN_IN_RIGHT, openConsole, startConsole, type Viewport } from "./page.ts";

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

/** Three of Main's questions, asked as one batch (m1, m2, m3), and one Ticket's open question older than all of them. */
const ASKED: readonly FakeEntry[] = [
  { id: "a1", at: AT - 30_000, kind: "assistant", text: "세 가지를 여쭤봅니다." },
  { id: "q1", at: AT - 25_000, kind: "question", text: "어느 브랜치로 머지할까요?", question: { event: "asked", id: "m1", text: "어느 브랜치로 머지할까요?", kind: "choice", blocking: false, askedAt: AT - 25_000, options: [
    { key: "dev", number: 1, label: "dev", result: "지금 머지" },
    { key: "main", number: 2, label: "main", result: "릴리스 뒤에", recommended: true },
  ] } },
  { id: "q2", at: AT - 24_000, kind: "question", text: "릴리스 노트에 이 수정을 적을까요?", question: { event: "asked", id: "m2", text: "릴리스 노트에 이 수정을 적을까요?", kind: "text", blocking: false, askedAt: AT - 24_000 } },
  { id: "q3", at: AT - 23_000, kind: "question", text: "리뷰어는 누구로 할까요?", question: { event: "asked", id: "m3", text: "리뷰어는 누구로 할까요?", kind: "text", blocking: true, askedAt: AT - 23_000 } },
];

const TICKETS = [{ ticketId: "T1", title: "릴리스 준비", status: "blocked", updatedAt: AT, questions: [
  { id: "q1", text: "범위를 릴리스 준비까지로 할까요?", blocking: true, askedAt: AT - 60_000 },
] }];

for (const [name, viewport] of [["wide", WIDE], ["narrow", NARROW]] as const) {
  test(`${name}: Main's questions are Question Report cards, and Ticket questions keep their waiting list without duplicates`, async () => {
    const fixture = await startConsole({ tickets: TICKETS, entries: { main: ASKED } });
    const { context, page } = await openConsole(browser, `${fixture.url}#/main`, viewport, { storage: MAIN_IN_RIGHT });
    try {
      if (viewport.width === NARROW.width) await page.click(".drawer-right-toggle");
      const cards = page.locator('.conv[data-view="main"] .main-question');
      await cards.first().waitFor();
      assert.equal(await cards.count(), 3, "one card per Main question record");
      assert.deepEqual(
        await cards.evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-main-question"), node.getAttribute("data-question-state")])),
        [["m1", "open"], ["m2", "open"], ["m3", "open"]],
      );
      // Each card has the Question Report shape: kind badge, question text, state, and its own controls.
      for (let index = 0; index < 3; index++) assert.equal(await cards.nth(index).locator(".report-kind").textContent(), "질문");
      const choice = cards.nth(0);
      assert.equal(await choice.locator(".main-question-option").count(), 2, "a choice question lists its options");
      assert.match((await choice.textContent()) ?? "", /1\./);
      assert.match((await choice.textContent()) ?? "", /dev/);
      assert.match((await choice.textContent()) ?? "", /지금 머지/);
      assert.match((await choice.textContent()) ?? "", /main/);
      assert.match((await choice.textContent()) ?? "", /릴리스 뒤에/);
      assert.match((await choice.textContent()) ?? "", /추천/);
      assert.equal(await choice.locator(".main-question-input").count(), 1, "a free-text answer is still available");
      assert.equal(await cards.nth(1).locator(".main-question-option").count(), 0, "a text question has no choices");
      assert.equal(await cards.nth(2).locator(".main-question-input").count(), 1);
      assert.match((await cards.nth(2).textContent()) ?? "", /답하기 전까지 멈춤/);

      // The waiting list is only for Ticket questions now: Main's open questions are not duplicated there.
      const waiting = page.locator('.conv[data-view="main"] .waiting');
      await waiting.waitFor();
      assert.equal(await waiting.getAttribute("data-waiting-count"), "1");
      assert.deepEqual(
        await waiting.locator(".waiting-card").evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-waiting-question"), node.getAttribute("data-waiting-source")])),
        [["q1", "ticket"]],
      );
      assert.equal(await page.locator('.conv[data-view="main"] .decisions').count(), 0, "no raw decision prose row");
      assert.equal(await page.locator('.conv[data-view="main"] .decisions-ledger').count(), 0);
      await shot(page, `waiting-on-you-${name}`);

      // Answering the choice card sends the answer with the question's id, as a message to Main.
      await choice.locator(".main-question-option").first().click();
      await choice.locator(".main-question-sent").waitFor();
      const said = () => fixture.sent.filter((each) => each.route === "say").map((each) => (each.body as { text: string }).text);
      assert.deepEqual(said(), ["선택: dev"], "the answer names the question's id");
      // The core closes the record: the card updates in place and its controls leave, without adding another card.
      fixture.push("main", [{ id: "q1c", at: AT + 5_000, kind: "question", text: "", question: { event: "closed", id: "m1", at: AT + 5_000, by: "answer" } }]);
      await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .main-question[data-main-question="m1"]')?.getAttribute("data-question-state") === "answered");
      assert.equal(await cards.count(), 3, "no duplicate card appeared");
      assert.equal(await choice.locator(".main-question-controls").count(), 0);
      assert.match((await choice.textContent()) ?? "", /답변함/);

      // A typed answer to another goes out with its id too.
      const text = cards.nth(1).locator(".main-question-input");
      await text.fill("네, 한 줄 넣어 주세요.");
      await text.press("Enter");
      await cards.nth(1).locator(".main-question-sent").waitFor();
      assert.deepEqual(said(), ["선택: dev", "네, 한 줄 넣어 주세요."]);
      fixture.push("main", [{ id: "q2c", at: AT + 6_000, kind: "question", text: "", question: { event: "closed", id: "m2", at: AT + 6_000, by: "answer" } }]);
      await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .main-question[data-main-question="m2"]')?.getAttribute("data-question-state") === "answered");
      assert.equal(await cards.count(), 3);
      assert.equal(await cards.nth(2).getAttribute("data-question-state"), "open", "the unanswered question stays open");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "the cards stay inside the phone's width");
      await shot(page, `waiting-on-you-${name}-answered`);
    } finally {
      await context.close();
      await fixture.close();
    }
  });
}

test("Main's waiting list keeps the Inbox order across simultaneous q9 and q10", async () => {
  const tickets = [{ ...TICKETS[0]!, questions: ["q9", "q10"].map(id => ({ id, text: id, blocking: false, askedAt: AT })) }];
  const fixture = await startConsole({ tickets, entries: { main: [{ id: "a1", at: AT - 30_000, kind: "assistant", text: "한 가지 여쭤봅니다." }] } });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, WIDE, { storage: MAIN_IN_RIGHT });
  try {
    const waiting = page.locator('.conv[data-view="main"] .waiting');
    await waiting.waitFor();
    assert.equal(await waiting.getAttribute("data-waiting-count"), "2");
    assert.deepEqual(await waiting.locator(".waiting-card").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-waiting-question"))), ["q9", "q10"]);
    assert.equal(await page.locator('.conv[data-view="main"] .main-question').count(), 0);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("a Main question withdrawn in a later entry updates its card in place, keeping one card per record", async () => {
  const fixture = await startConsole({ tickets: [], entries: { main: ASKED } });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, WIDE, { storage: MAIN_IN_RIGHT });
  try {
    const cards = page.locator('.conv[data-view="main"] .main-question');
    await cards.first().waitFor();
    assert.equal(await cards.count(), 3);
    fixture.push("main", [{ id: "q3c", at: AT + 1_000, kind: "question", text: "", question: { event: "closed", id: "m3", at: AT + 1_000, by: "withdrawn" } }]);
    await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .main-question[data-main-question="m3"]')?.getAttribute("data-question-state") === "withdrawn");
    assert.equal(await cards.count(), 3, "the withdrawn question keeps its one card");
    const withdrawn = cards.nth(2);
    assert.match((await withdrawn.textContent()) ?? "", /철회됨/);
    assert.equal(await withdrawn.locator(".main-question-controls").count(), 0);
    assert.equal(await page.locator('.conv[data-view="main"] .waiting').count(), 0);
  } finally {
    await context.close();
    await fixture.close();
  }
});
