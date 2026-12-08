// The Inbox's handling rules on the real page, against the fake core that keeps the marks: one row per Ticket, a progress
// Report handled by opening it, a result Report read but kept until 처리, the 처리됨 view with undo, and a question put
// away under 나중에. The owner asked for these shots at 1440 (light and dark) and 390 (PIVOT_REPORT_SCREENSHOT_DIR).
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole } from "./page.ts";

const AT = 1_790_000_000_000;

let browser: Browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (dir === undefined) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
}

const READY = { state: "ready", text: "PR #392 열림, 체크 통과", receivedAt: AT, seq: 4 };
const fixture = {
  tickets: [
    { ticketId: "T1", title: "벤치 B", status: "working", updatedAt: AT, latestReport: { state: "progress", text: "벤치 B 62% · 08:45 종료 예상", receivedAt: AT - 1_800_000, seq: 1 } },
    { ticketId: "T2", title: "PR 392", status: "completed", updatedAt: AT, latestReport: READY },
    {
      ticketId: "T3",
      title: "staging DB",
      status: "blocked",
      updatedAt: AT - 720_000,
      questions: [{ id: "q1", text: "staging DB 비밀번호는 어느 것으로 할까요?", blocking: true, askedAt: AT - 720_000 }],
      latestReport: { state: "blocked", text: "DB 접속 정보가 필요합니다.", receivedAt: AT - 720_000, seq: 2 },
    },
    { ticketId: "T4", title: "rebase", status: "attention", updatedAt: AT - 7_200_000, questions: [{ id: "q2", text: "rebase로 정리할까요, merge로 둘까요?", blocking: false, askedAt: AT - 7_200_000 }] },
  ],
  entries: {
    main: [
      { id: "r2", at: AT, kind: "report", text: "[report ticket T2] state: ready\nPR #392 열림, 체크 통과", report: { ...READY, ticketId: "T2" } },
      { id: "r1", at: AT - 1_800_000, kind: "report", text: "[report ticket T1] state: progress\n벤치 B 62% · 08:45 종료 예상", report: { state: "progress", text: "벤치 B 62% · 08:45 종료 예상", ticketId: "T1", receivedAt: AT - 1_800_000, seq: 1 } },
    ],
  },
};

test("the Inbox groups by Ticket, handles a progress Report by reading it, and a result one only by 처리", async () => {
  const fixtureServer = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector(".inbox-rows");
    assert.equal(await page.locator(".inbox-row").count(), 4, "one row per Ticket");
    const bands = (await page.locator(".inbox-band").allTextContents()).join("|");
    assert.match(bands, /멈춤1/, "the blocking question");
    assert.match(bands, /결정1/, "the open question");
    assert.match(bands, /보고2/, "the two Reports");

    // A progress Report is handled by opening it, and only once its card is drawn.
    await page.click('.inbox-report[data-inbox-report="T1"] .inbox-open');
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-ticket="T1"][data-report-focus]');
    await page.waitForFunction(() => document.querySelectorAll('.inbox-report[data-inbox-report="T1"]').length === 0);
    assert.match((await page.locator(".inbox-handled-toggle").textContent()) ?? "", /처리됨 1/);

    // The 처리됨 view names how it was handled and undoes it; it comes back read.
    await page.click(".inbox-handled-toggle");
    const handled = page.locator('.inbox-handled[data-inbox-handled="handled:T1"]');
    await handled.waitFor();
    assert.match((await handled.textContent()) ?? "", /읽음 = 처리/);
    await handled.getByRole("button", { name: /되돌리기/ }).click();
    await page.waitForFunction(() => document.querySelectorAll(".inbox-handled").length === 0);
    assert.match((await page.locator(".inbox-handled-toggle").textContent()) ?? "", /처리됨 0/);
    await page.click(".inbox-handled-toggle");
    await page.waitForSelector('.inbox-report[data-inbox-report="T1"]');
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T1"][data-unread="1"]').count(), 0, "undo returns it read, not fresh");

    // A result Report stays, read, until 처리.
    await page.click('.inbox-report[data-inbox-report="T2"] .inbox-open');
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-ticket="T2"][data-report-focus]');
    await page.waitForFunction(() => document.querySelectorAll('.inbox-report[data-inbox-report="T2"][data-unread="1"]').length === 0);
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T2"]').count(), 1, "a result Report stays after opening");
    await page.click('.inbox-report[data-inbox-report="T2"] .inbox-action');
    await page.waitForFunction(() => document.querySelectorAll('.inbox-report[data-inbox-report="T2"]').length === 0);
    await page.click(".inbox-handled-toggle");
    assert.match((await page.locator('.inbox-handled[data-inbox-handled="handled:T2"]').textContent()) ?? "", /처리 버튼/);
    await page.click(".inbox-handled-toggle");

    // A question can be put away under 나중에, still unanswered, and brought back.
    await page.click('.inbox-question-row:has-text("staging DB 비밀번호") .inbox-action');
    await page.waitForFunction(() => document.querySelectorAll(".inbox-aside").length === 1);
    assert.equal(await page.locator(".inbox-aside").count(), 1, "나중에 holds the set-aside question");
    await page.locator(".inbox-aside summary").click();
    assert.match((await page.locator(".inbox-aside").textContent()) ?? "", /staging DB 비밀번호/);
    await page.click(".inbox-aside .inbox-question-row .inbox-action");
    await page.waitForFunction(() => document.querySelectorAll(".inbox-aside").length === 0);
    assert.match((await page.locator(".inbox-band").allTextContents()).join("|"), /멈춤1/, "the question is back where it was");

    // The marks are the core's: a reload reads the same list.
    await page.reload();
    await page.waitForSelector(".inbox-rows");
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T1"]').count(), 1, "the undone progress Report is back");
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T2"]').count(), 0, "the handled result Report is still gone");
    assert.match((await page.locator(".inbox-handled-toggle").textContent()) ?? "", /처리됨 1/);
  } finally {
    await context.close();
    await fixtureServer.close();
  }
});

test("a reply handles the Report it was sent for while another is opened", async () => {
  const fixtureServer = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector(".inbox-rows");
    // The person opens the Ready Report: that is the Report a Main message would answer.
    await page.click('.inbox-report[data-inbox-report="T2"] .inbox-open');
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-ticket="T2"][data-report-focus]');

    // Main is busy with the message; while it waits, the person opens another Report.
    fixtureServer.say.hold();
    const sayRequest = page.waitForRequest((request) => request.url().endsWith("/api/say") && request.method() === "POST");
    const field = page.locator('.composer[data-view="main"] .composer-input');
    await field.fill("보고 잘 봤습니다");
    await field.press("Enter");
    await sayRequest;
    await page.click('.inbox-report[data-inbox-report="T1"] .inbox-open');
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-ticket="T1"][data-report-focus]');
    fixtureServer.say.release();

    // Both leave: T2 because the reply handled it, T1 because opening a progress Report does.
    await page.waitForFunction(() => (document.querySelector(".inbox-handled-toggle")?.textContent ?? "").includes("처리됨 2"));
    await page.click(".inbox-handled-toggle");
    await page.waitForSelector('.inbox-handled[data-inbox-handled="handled:T2"]');
    assert.match((await page.locator('.inbox-handled[data-inbox-handled="handled:T2"]').textContent()) ?? "", /Main에 답장/, "the Report the reply was sent for is the one the reply handled");
    assert.match((await page.locator('.inbox-handled[data-inbox-handled="handled:T1"]').textContent()) ?? "", /읽음 = 처리/, "the Report opened while Main was busy was handled by its own opening");
  } finally {
    await context.close();
    await fixtureServer.close();
  }
});

test("the Inbox's screenshots at 1440 light and dark and 390", async () => {
  if (process.env.PIVOT_REPORT_SCREENSHOT_DIR === undefined) return;
  const fixtureServer = await startConsole(fixture);
  try {
    for (const [name, viewport, media] of [
      ["after-inbox-light-1440", { width: 1440, height: 900 }, { colorScheme: "light" as const }],
      ["after-inbox-dark-1440", { width: 1440, height: 900 }, { colorScheme: "dark" as const }],
      ["after-inbox-light-390", PHONE, { colorScheme: "light" as const }],
    ] as const) {
      const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, viewport, media);
      try {
        await page.waitForSelector("#app[data-shell]");
        if (viewport.width > 720) await page.waitForSelector(".inbox-rows");
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))));
        await shot(page, name);
      } finally {
        await context.close();
      }
    }
  } finally {
    await fixtureServer.close();
  }
});
