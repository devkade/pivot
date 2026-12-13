// A Report's follow-up keeps its own tab, so the next instruction comes from the same place, and that tab closes once
// the person opens something else: only the tab they left goes, and what they opened stays. A Report nobody sent from,
// a pinned one and 확인함's own Report keep the behaviour they had.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleFixture } from "./page.ts";

const AT = 1_790_000_000_000;
const FIRST = { state: "ready", text: "첫 번째 보고: 초안을 올렸습니다.", receivedAt: AT - 10_000, seq: 1 };
const SECOND = { state: "ready", text: "두 번째 보고: 최종본을 올렸습니다.", receivedAt: AT, seq: 2 };

let browser: Browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

const fixture: ConsoleFixture = {
  tickets: [{ ticketId: "T1", title: "PR 392", status: "working", updatedAt: AT, latestReport: SECOND }],
  entries: {
    main: [
      { id: "r1", at: FIRST.receivedAt, kind: "report", report: { ...FIRST, ticketId: "T1" } },
      { id: "r2", at: SECOND.receivedAt, kind: "report", report: { ...SECOND, ticketId: "T1" } },
    ],
  },
};

const doc = (seq: number) => `.report-page[data-report-view='report:T1:${seq}']`;
const tabOf = (page: Page, key: string) => page.locator(`.tab:has([data-view="${key}"])`);
const selected = (page: Page, key: string) => page.locator(`.tab-label[data-view="${key}"][aria-selected="true"]`);

/** Types `text` in the Report's composer and sends it: the draft clears only once the host has taken the message. */
async function followUp(page: Page, seq: number, text: string): Promise<void> {
  const input = `${doc(seq)} .composer-input`;
  await page.fill(input, text);
  await page.press(input, "Enter");
  await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLTextAreaElement).value === "", input);
}

test("canceling or editing a queued reply keeps its Report in the Inbox", async () => {
  const server = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${server.url}#/report/T1/2`, DESKTOP);
  try {
    await page.route("**/api/say", (route) => route.fulfill({ json: { result: "accepted", inputMode: "queue" } }));
    await page.route("**/api/withdraw", (route) => route.fulfill({ json: { result: "withdrawn" } }));
    await page.waitForSelector(".report-body");
    for (const action of ["cancel", "edit"]) {
      await followUp(page, 2, action);
      const row = page.locator(".report-page .pending-row");
      await row.locator(`.pending-${action}`).click({ timeout: 5000 });
      await row.waitFor({ state: "detached" });
      assert.equal(await page.locator(".report-flag").textContent(), "작업자 완료 보고");
      assert.equal(await page.locator('.inbox-report[data-inbox-report="T1"]').count(), 1);
    }
  } finally {
    await context.close();
    await server.close();
  }
});

test("a follow-up keeps its Report's tab until the person opens another one, and then only that tab closes", async () => {
  const server = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${server.url}#/report/T1/1`, DESKTOP);
  try {
    await page.waitForSelector(doc(1));
    await page.evaluate(() => {
      location.hash = "#/report/T1/2";
    });
    await selected(page, "report:T1:2").waitFor();

    await followUp(page, 2, "1번 지시: 로그부터 봐 주세요");
    await page.waitForFunction(() => document.querySelector(".status-line")?.textContent?.startsWith("후속 요청 → Main") === true);
    assert.equal(await tabOf(page, "report:T1:2").count(), 1, "the tab it was sent from stays");
    assert.equal(await selected(page, "report:T1:2").count(), 1, "and it is still the tab the page shows");

    // A second instruction follows from the same tab, as several arrive in a row.
    await followUp(page, 2, "2번 지시: 다음은 테스트입니다");
    assert.equal(await tabOf(page, "report:T1:2").count(), 1, "a send keeps the page where it is, however many follow");

    // The earlier Report was open all along: it is not the tab the person left, so it stays.
    await page.click('.tab-label[data-view="report:T1:1"]');
    await selected(page, "report:T1:1").waitFor();
    await tabOf(page, "report:T1:2").waitFor({ state: "detached" });
    assert.equal(await tabOf(page, "report:T1:1").count(), 1, "the tab already open to the left is untouched");
    assert.equal(await tabOf(page, "main").count(), 1);
  } finally {
    await context.close();
    await server.close();
  }
});

test("moving to Main while the request is out closes the left Report once it lands, and Main stays", async () => {
  const server = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${server.url}#/report/T1/2`, DESKTOP);
  try {
    await page.waitForSelector(doc(2));
    server.say.hold();
    await page.fill(`${doc(2)} .composer-input`, "지시: 회귀 테스트도 돌려 주세요");
    await page.press(`${doc(2)} .composer-input`, "Enter");
    await page.click('.tab-label[data-view="main"]');
    await selected(page, "main").waitFor();
    assert.equal(await tabOf(page, "report:T1:2").count(), 1, "nothing is known about the request yet, so its tab waits");

    server.say.release();
    await tabOf(page, "report:T1:2").waitFor({ state: "detached" });
    assert.equal(await selected(page, "main").count(), 1, "the view opened meanwhile is what the page shows");
  } finally {
    await context.close();
    await server.close();
  }
});

test("확인함 closes its Report on the press, and a Report no follow-up left keeps its tab", async () => {
  const server = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${server.url}#/report/T1/2`, DESKTOP);
  try {
    const input = `${doc(2)} .composer-input`;
    // A draft typed and never sent claims nothing: opening Main leaves the Report's tab where it is.
    await page.fill(input, "아직 보내지 않은 지시");
    await page.click('.tab-label[data-view="main"]');
    await selected(page, "main").waitFor();
    assert.equal(await tabOf(page, "report:T1:2").count(), 1, "a Report nobody sent from stays open");

    await page.click('.tab-label[data-view="report:T1:2"]');
    await selected(page, "report:T1:2").waitFor();
    assert.equal(await page.inputValue(input), "아직 보내지 않은 지시", "and its draft is still there");
    await page.click(".report-handle");
    await selected(page, "main").waitFor();
    await tabOf(page, "report:T1:2").waitFor({ state: "detached" });
    assert.equal(server.sent.filter((each) => each.route === "say").length, 0, "확인함 tells Main nothing, as before");
  } finally {
    await context.close();
    await server.close();
  }
});
