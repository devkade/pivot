// One Report, one word: the chip on Main's card, the head of the Report's own document and the Inbox's row all name the
// kind out of the same place, so a person reading the same Report on three surfaces reads one word. Checked in Chrome.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

const NOW = Date.now();
const REPORT = { state: "ready", text: "The divider is fixed.", receivedAt: NOW, seq: 1, ticketId: "T1" };

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Fix the build", status: "completed", updatedAt: NOW, latestReport: { state: "ready", text: "The divider is fixed.", receivedAt: NOW, seq: 1 } }],
    entries: {
      main: [{ id: "r1", at: NOW, kind: "report", text: "Report: the divider is fixed.", report: REPORT }],
      T1: [{ id: "r1", at: NOW, kind: "report", text: "Report: the divider is fixed.", report: REPORT }],
    },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

/** The kind a surface draws, and the word it draws for it. */
const chipOf = async (page: Page, selector: string) => {
  const chip = page.locator(selector).first();
  await chip.waitFor({ state: "visible" });
  return { kind: await chip.getAttribute("data-report-kind"), word: ((await chip.textContent()) ?? "").trim() };
};

test("Main's card, the Report's document and the Inbox name the same Report with one word", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    // Main's card.
    const card = await chipOf(page, '.conv[data-view="main"] .report-kind');
    assert.deepEqual(card, { kind: "ready", word: "완료" }, "the card says the kind alone");
    // The Report's own document.
    await page.evaluate(() => (location.hash = "#/report/T1/1"));
    await page.waitForSelector(".report-page");
    const document = await chipOf(page, ".report-page [data-report-kind]");
    assert.equal(document.kind, card.kind, "the document names the same kind");
    assert.equal(document.word, "작업자 완료 보고", "and says whose report it is, and how it ended, out of the same word");
    // The Inbox's row for the same Report.
    await page.evaluate(() => (location.hash = "#/main"));
    await page.waitForSelector('.conv[data-view="main"] .report-kind');
    const row = await chipOf(page, ".inbox-rows [data-report-kind]");
    assert.equal(row.kind, card.kind, "the Inbox row names the same kind");
    assert.equal(row.word, "완료 보고", "and reads the word the document's own chip is built from, with no state's English name beside it");
  } finally {
    await context.close();
  }
});
