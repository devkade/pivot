// The Inbox's Tickets (#149), in Chrome at 1280 wide: every in-flight Ticket is listed however many newer ones there
// are, those waiting on a person first; each row says its state in a word; the finished section counts every finished
// Ticket and shows them a page at a time behind "더 보기".
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer, type FakeTicket } from "./page.ts";

const NOW = Date.now();
const HOUR = 3_600_000;
const question = (askedAt: number, blocking: boolean) => [{ id: "q1", text: "which way?", blocking, askedAt }];

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  const tickets: FakeTicket[] = [
    // Thirty newer Tickets in flight: more than one page of the list.
    ...Array.from({ length: 30 }, (_, i) => ({ ticketId: `W${i}`, title: `Busy ${i}`, status: "working", updatedAt: NOW - i * 1000 })),
    { ticketId: "Q1", title: "Old and quiet", status: "idle", updatedAt: NOW - 30 * 24 * HOUR },
    { ticketId: "B1", title: "Waits on a person", status: "blocked", updatedAt: NOW - 2 * HOUR, questions: question(NOW - 3 * HOUR, true) },
    { ticketId: "A1", title: "Carries on with a question", status: "attention", updatedAt: NOW - 60_000, questions: question(NOW - HOUR, false) },
    ...Array.from({ length: 45 }, (_, i) => ({ ticketId: `C${i}`, title: `Done ${i}`, status: "completed", updatedAt: NOW - 24 * HOUR - i * 1000 })),
  ];
  server = await startConsole({ tickets, entries: { main: [{ id: "m1", at: NOW, kind: "user", text: "main entry 1" }] } });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const rows = ".sidebar .nav-item";

test("every Ticket in flight is listed, Blocked then Attention first, each row saying its state in a word", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.click(".left-tickets");
    await page.waitForSelector(`${rows}:has-text("Old and quiet")`);
    assert.equal(await page.locator('.left-tickets .lview-count').textContent(), "31", "30 Working and one Attention; Idle, Blocked and finished do not count");
    assert.equal(await page.locator('#left-panel-tickets .lview-h .lview-count').textContent(), "53", "heading retains the full loaded list count: 33 in flight plus the first 20 finished");
    const listed = await page.$$eval(rows, (items) => items.map((item) => [item.querySelector(".nav-title")?.textContent, item.querySelector(".nav-word")?.textContent]));
    // The list is the Tickets themselves (Main is the sidebar's own row, and there is no All row above them).
    assert.deepEqual(listed.slice(0, 3), [["Waits on a person", "답 필요"], ["Carries on with a question", "질문 있음"], ["Busy 0", "진행 중"]]);
    assert.equal(listed.filter(([title]) => title?.startsWith("Busy")).length, 30, "past the list's first page");
    assert.deepEqual(listed.find(([title]) => title === "Old and quiet"), ["Old and quiet", "대기 중"], "a quiet Ticket in flight never drops off");
    assert.match((await page.getAttribute(`${rows}:has-text("Waits on a person")`, "aria-label")) ?? "", /^Waits on a person, T-32, 답 필요, \d+시간 전$/);
  } finally {
    await context.close();
  }
});

test("search finds the 21st finished Ticket before declaring no match", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.click(".left-tickets");
    await page.waitForSelector(".sidebar .nav-section-toggle >> text=종료 (45)");
    const search = page.getByRole("searchbox", { name: "Ticket 검색" });
    await search.fill("T-54");
    await page.waitForSelector(".sidebar .nav-item, .sidebar .nav-empty");
    assert.deepEqual(await page.locator(`${rows} .nav-title`).allTextContents(), ["Done 20"]);
    await search.fill("Done 44");
    assert.deepEqual(await page.locator(`${rows} .nav-title`).allTextContents(), ["Done 44"]);
    await search.fill("missing-ticket");
    await page.waitForSelector(".sidebar .nav-empty");
  } finally {
    await context.close();
  }
});

test("the finished section counts every finished Ticket and shows them a page at a time", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  const finished = `${rows}[data-section="finished"]`;
  try {
    await page.click(".left-tickets");
    await page.waitForSelector(".sidebar .nav-section-toggle >> text=종료 (45)");
    await page.click(".sidebar .nav-section-toggle");
    await page.waitForSelector(finished);
    assert.equal(await page.locator(finished).count(), 20);
    await page.click(".sidebar .nav-more");
    await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 40, finished);
    assert.equal(await page.evaluate(() => document.activeElement?.querySelector(".nav-title")?.textContent), "Done 20", "focus moves to the first row the read added");
    await page.click(".sidebar .nav-more");
    await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 45, finished);
    assert.equal(await page.isVisible(".sidebar .nav-more"), false, "nothing more to show");
    assert.ok(await page.isVisible(".sidebar .nav-section-toggle >> text=종료 (45)"));
  } finally {
    await context.close();
  }
});

test("a row's dot: work in flight is the live colour and a Ticket that ended is the quiet one", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  const finished = `${rows}[data-section="finished"]`;
  try {
    await page.click(".left-tickets");
    await page.waitForSelector(`${rows}:has-text("Busy 0")`);
    const dotOf = (selector: string) => page.locator(`${selector} .state`).getAttribute("class");
    assert.match((await dotOf(`${rows}:has-text("Busy 0")`)) ?? "", /\bbg-ok\b/, "진행 중 is the live tone");
    assert.match((await dotOf(`${rows}:has-text("Waits on a person")`)) ?? "", /\bbg-error\b/, "a Ticket waiting on a person is never quieter");
    await page.click(".sidebar .nav-section-toggle");
    await page.waitForSelector(finished);
    assert.match((await dotOf(`${finished}:has-text("Done 0")`)) ?? "", /\bbg-mute\b/, "종료 is quiet, not live");
  } finally {
    await context.close();
  }
});
