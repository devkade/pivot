// #306: Main's questions open as records with ids, and the console shows every open question — Main's and the Tickets' —
// in one "waiting on you" list, oldest first, each with its id, age and source. Answering a card sends the answer with
// the question's id, and the record leaves the list when its close reaches the page. Checked at 1440 and 390.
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
  { id: "q1", at: AT - 25_000, kind: "question", text: "어느 브랜치로 머지할까요?", question: { event: "asked", id: "m1", text: "어느 브랜치로 머지할까요?", kind: "choice", blocking: false, askedAt: AT -25_000, options: [
    { key: "dev", label: "dev", result: "지금 머지" },
    { key: "main", label: "main", result: "릴리스 뒤에", recommended: true },
  ] } },
  { id: "q2", at: AT - 24_000, kind: "question", text: "릴리스 노트에 이 수정을 적을까요?", question: { event: "asked", id: "m2", text: "릴리스 노트에 이 수정을 적을까요?", kind: "text", blocking: false, askedAt: AT - 24_000 } },
  { id: "q3", at: AT - 23_000, kind: "question", text: "리뷰어는 누구로 할까요?", question: { event: "asked", id: "m3", text: "리뷰어는 누구로 할까요?", kind: "text", blocking: true, askedAt: AT - 23_000 } },
];

const TICKETS = [{ ticketId: "T1", title: "릴리스 준비", status: "blocked", updatedAt: AT, questions: [
  { id: "q1", text: "범위를 릴리스 준비까지로 할까요?", blocking: true, askedAt: AT - 60_000 },
] }];

for (const [name, viewport] of [["wide", WIDE], ["narrow", NARROW]] as const) {
  test(`${name}: the waiting list holds Main's and the Ticket's open questions, oldest first, and answering one leaves it`, async () => {
    const fixture = await startConsole({ tickets: TICKETS, entries: { main: ASKED } });
    const { context, page } = await openConsole(browser, `${fixture.url}#/main`, viewport, { storage: MAIN_IN_RIGHT });
    try {
      if (viewport.width === NARROW.width) await page.click(".drawer-right-toggle");
      const waiting = page.locator('.conv[data-view="main"] .waiting');
      await waiting.waitFor();
      // Every open question in one list: the Ticket's oldest first, then Main's three, each with its id and source.
      assert.equal(await waiting.getAttribute("data-waiting-count"), "4");
      assert.deepEqual(
        await waiting.locator(".waiting-card").evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-waiting-question"), node.getAttribute("data-waiting-source")])),
        [["q1", "ticket"], ["m1", "main"], ["m2", "main"], ["m3", "main"]],
      );
      const cards = waiting.locator(".waiting-card");
      // Each card names its id, who asked, how long it has waited and whether it blocks.
      assert.match((await cards.nth(0).textContent()) ?? "", /T-1/);
      assert.match((await cards.nth(0).textContent()) ?? "", /답하기 전까지 멈춤/);
      assert.match((await cards.nth(1).textContent()) ?? "", /m1/);
      assert.match((await cards.nth(1).textContent()) ?? "", /Main/);
      // The age is a measured time: a clock word or a date, never empty.
      assert.match((await cards.nth(1).locator(".waiting-age").textContent()) ?? "", /방금|전|어제|\d+월 \d+일/);
      // A Ticket's question is read here and answered in its own view; Main's own are answered here.
      assert.equal(await cards.nth(0).locator(".waiting-answer").count(), 0, "a Ticket's question has no answer box here");
      assert.equal(await cards.nth(1).locator(".waiting-option").count(), 2, "a choice question offers its options");
      assert.match((await cards.nth(1).textContent()) ?? "", /추천/);
      assert.equal(await cards.nth(2).locator(".waiting-input").count(), 1, "a text question takes a typed answer");
      await shot(page, `waiting-on-you-${name}`);

      // Answering the choice card sends the answer with the question's id, as a message to Main.
      await cards.nth(1).locator(".waiting-option").first().click();
      await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .waiting')?.getAttribute("data-waiting-count") === "3");
      const said = fixture.sent.filter((each) => each.route === "say").map((each) => (each.body as { text: string }).text);
      assert.deepEqual(said, ["m1: 선택: dev"], "the answer names the question's id");
      // The record left the list once it was answered; the other three stay.
      assert.equal(await waiting.getAttribute("data-waiting-count"), "3");
      assert.deepEqual(
        await waiting.locator(".waiting-card").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-waiting-question"))),
        ["q1", "m2", "m3"],
      );
      // The core closes the record: its close entry takes the card out for good.
      fixture.push("main", [{ id: "q1c", at: AT + 5_000, kind: "question", text: "", question: { event: "closed", id: "m1", at: AT + 5_000, by: "answer" } }]);
      await page.waitForFunction(() => document.querySelectorAll('.conv[data-view="main"] .waiting-card').length === 3);
      // A typed answer to another goes out with its id too.
      const text = waiting.locator('.waiting-card[data-waiting-question="m2"] .waiting-input');
      await text.fill("네, 한 줄 넣어 주세요.");
      await text.press("Enter");
      await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .waiting')?.getAttribute("data-waiting-count") === "2");
      assert.deepEqual(fixture.sent.filter((each) => each.route === "say").map((each) => (each.body as { text: string }).text), ["m1: 선택: dev", "m2: 네, 한 줄 넣어 주세요."]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "the list stays inside the phone's width");
      await shot(page, `waiting-on-you-${name}-answered`);
    } finally {
      await context.close();
      await fixture.close();
    }
  });
}

test("a Ticket's open question alone still reads in Main's waiting list", async () => {
  const fixture = await startConsole({ tickets: TICKETS, entries: { main: [{ id: "a1", at: AT - 30_000, kind: "assistant", text: "한 가지 여쭤봅니다." }] } });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, WIDE, { storage: MAIN_IN_RIGHT });
  try {
    const waiting = page.locator('.conv[data-view="main"] .waiting');
    await waiting.waitFor();
    assert.equal(await waiting.getAttribute("data-waiting-count"), "1");
    assert.deepEqual(await waiting.locator(".waiting-card").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-waiting-question"))), ["q1"]);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("a withdrawn record leaves the waiting list too", async () => {
  const fixture = await startConsole({ tickets: TICKETS, entries: { main: ASKED } });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, WIDE, { storage: MAIN_IN_RIGHT });
  try {
    const waiting = page.locator('.conv[data-view="main"] .waiting');
    await waiting.waitFor();
    fixture.push("main", [{ id: "q3c", at: AT + 1_000, kind: "question", text: "", question: { event: "closed", id: "m3", at: AT + 1_000, by: "withdrawn" } }]);
    await page.waitForFunction(() => document.querySelector('.conv[data-view="main"] .waiting')?.getAttribute("data-waiting-count") === "3");
    assert.deepEqual(
      await waiting.locator(".waiting-card").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-waiting-question"))),
      ["q1", "m1", "m2"],
    );
  } finally {
    await context.close();
    await fixture.close();
  }
});
