// An Executor's Report reaches the Inbox as an arrival, and opening it lands on the report card itself: the core admits
// that card to Main, not to the Ticket's Executor transcript, so the row opens Main where the card is drawn. The row is
// read only after the card is on screen, and the marks outlive a reload. The page, host routes and files are real; the
// core is the console fake, with the report entries in Main as production puts them.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole } from "./page.ts";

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

const table = {
  type: "table",
  columns: ["case", "result"],
  rows: [
    ["10,000 steps", "9,840"],
    ["peak energy drift", "3.1e-8"],
  ],
};

const PROGRESS = { state: "progress", text: "벤치 B 62% · 08:45 종료 예상", receivedAt: AT, seq: 1 };

test("a Report arrives in the Inbox, opens on the card Main holds, and is read only once drawn", async () => {
  const fixture = await startConsole({
    tickets: [
      { ticketId: "T1", title: "벤치 B 실행", status: "working", updatedAt: AT, latestReport: PROGRESS },
      {
        ticketId: "T2",
        title: "설치 실패",
        status: "blocked",
        updatedAt: AT - 1000,
        questions: [{ id: "q1", text: "호환되는 설치 패키지가 없습니다. 버전을 바꿀까요?", blocking: true, askedAt: AT - 2000 }],
        latestReport: { state: "blocked", text: "호환이 없어 세 번 실패했습니다.", receivedAt: AT - 1000, seq: 1 },
      },
    ],
    entries: {
      // The Ticket transcripts hold the Executor's own work, and no Report: the core admits each Report to Main.
      T1: [{ id: "e1", at: AT - 9000, kind: "assistant", text: "running bench B" }],
      T2: [{ id: "e2", at: AT - 8000, kind: "assistant", text: "install failed" }],
      main: [
        {
          id: "r2",
          at: AT - 1000,
          kind: "report",
          text: "[report ticket T2] state: blocked; reply in thread fake\n호환이 없어 세 번 실패했습니다.",
          report: { state: "blocked", text: "호환이 없어 세 번 실패했습니다.", ticketId: "T2", seq: 1, receivedAt: AT - 1000 },
        },
        {
          id: "r1",
          at: AT,
          kind: "report",
          text: "[report ticket T1] state: progress; reply in thread fake\n벤치 B 62% · 08:45 종료 예상",
          report: { state: "progress", text: "벤치 B 62% · 08:45 종료 예상", ticketId: "T1", picture: table, seq: 1, receivedAt: AT },
        },
      ],
    },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/ticket/T2`, DESKTOP);
  try {
    await page.waitForSelector(".inbox-rows");
    // T2's blocking question keeps it in 멈춤, so its Report does not also take a row (one row per Ticket).
    assert.deepEqual(await page.locator(".inbox-band").allTextContents(), ["멈춤1Executor가 답을 기다림", "보고1처리하면 빠짐"], "the blocking question and the one arrival are listed");
    assert.equal(await page.locator('.inbox-report:has-text("벤치 B 62%")').count(), 1, "the progress Report is an arrival");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1, "the arrival is unread");
    await shot(page, "after-inbox");

    // The Ticket's Executor transcript has no Report card, so the row must not pretend one is there.
    assert.equal(await page.locator('.conv[data-view="ticket:T2"] .row.report').count(), 0);

    await page.click('.inbox-report:has-text("벤치 B 62%")');
    const card = page.locator('.conv[data-view="main"] .row.report[data-report-ticket="T1"]').last();
    await card.waitFor();
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-ticket="T1"][data-report-focus]');
    assert.equal(await card.isVisible(), true, "the report card the core holds is on screen");
    assert.match((await card.textContent()) ?? "", /벤치 B 62%/, "it is the Report the Inbox named");
    assert.equal(await card.locator('.report-picture[data-picture="table"] table').count(), 1, "the #384 card draws the Report's picture");
    await shot(page, "after-report");

    // Only after the card is drawn is the Report read, and a progress one is handled by that alone: it leaves the list.
    await page.waitForFunction(() => document.querySelectorAll(".inbox-report").length === 0);
    assert.match((await page.locator(".inbox-handled-toggle").textContent()) ?? "", /처리됨 1/, "the progress Report is handled, counted in 처리됨");

    await page.reload();
    await page.waitForSelector(".inbox-rows");
    assert.equal(await page.locator(".inbox-report").count(), 0, "the handled mark survives the reload");
    assert.match((await page.locator(".inbox-handled-toggle").textContent()) ?? "", /처리됨 1/);

    fixture.update("T1", { latestReport: { state: "ready", text: "벤치 B 완료 · 9,840/10,000", receivedAt: AT + 5000, seq: 2 } });
    await page.reload();
    await page.waitForSelector('.inbox-report:has-text("벤치 B 완료")');
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1, "a newer Report than the handled one is fresh again");
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("an arrival waits for its own card when an older report is already in Main", async () => {
  // The Ticket summary moves before Main's queue places the entry: the older card is on screen, the newer arrival is
  // already listed. Opening it must not take the older card and mark the newer report read.
  const fixture = await startConsole({
    tickets: [{ ticketId: "T1", title: "벤치 B 실행", status: "working", updatedAt: AT, latestReport: { state: "progress", text: "이전 보고", receivedAt: AT, seq: 1 } }],
    entries: {
      T1: [{ id: "e1", at: AT - 9000, kind: "assistant", text: "running bench B" }],
      main: [
        {
          id: "r1",
          at: AT,
          kind: "report",
          text: "[report ticket T1] state: progress; reply in thread fake\n이전 보고",
          report: { state: "progress", text: "이전 보고", ticketId: "T1", seq: 1, receivedAt: AT },
        },
      ],
    },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-seq="1"]');
    // A newer Report is accepted: the Ticket list sees it first, while Main is busy and has not placed its entry.
    fixture.update("T1", { latestReport: { state: "ready", text: "새 보고", receivedAt: AT + 1000, seq: 2 } });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForSelector('.inbox-report:has-text("새 보고")');
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1);

    await page.click('.inbox-report:has-text("새 보고")');
    // Two frames: the focus pass has run against the cards Main holds.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))));
    assert.equal(await page.locator('.conv[data-view="main"] .row.report[data-report-seq="1"][data-report-focus]').count(), 0, "the older card is not the arrival");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1, "the arrival stays unread until its own card is drawn");

    fixture.push("main", [
      {
        id: "r2",
        at: AT + 1200,
        kind: "report",
        text: "[report ticket T1] state: ready; reply in thread fake\n새 보고",
        report: { state: "ready", text: "새 보고", ticketId: "T1", seq: 2, receivedAt: AT + 1000 },
      },
    ]);
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-seq="2"][data-report-focus]');
    await page.waitForFunction(() => document.querySelectorAll(".inbox-report[data-unread='1']").length === 0);
    assert.equal(await page.locator(".inbox-report").count(), 1, "a result Report stays, read, until 처리");
    assert.match((await page.locator(".inbox-report").textContent()) ?? "", /읽음/, "and says it was read");
  } finally {
    await context.close();
    await fixture.close();
  }
});

const fillers = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `f${index}`, at: AT + index, kind: "assistant", text: `filler ${index}` }));

test("an arrival beyond Main's loaded window is read back, then shown and read", async () => {
  const fixture = await startConsole({
    tickets: [{ ticketId: "T1", title: "오래된 보고", status: "completed", updatedAt: AT, latestReport: { state: "ready", text: "로드 창 밖 보고", receivedAt: AT, seq: 1 } }],
    entries: {
      main: [
        {
          id: "r1",
          at: AT - 1000,
          kind: "report",
          text: "[report ticket T1] state: ready; reply in thread fake\n로드 창 밖 보고",
          report: { state: "ready", text: "로드 창 밖 보고", ticketId: "T1", seq: 1, receivedAt: AT - 1000 },
        },
        ...fillers(24),
      ],
    },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, { width: 1440, height: 900 });
  try {
    await page.waitForSelector(".inbox-report");
    assert.equal(await page.locator('.conv[data-view="main"] .row.report[data-report-ticket="T1"]').count(), 0, "the report starts outside Main's loaded window");

    await page.click('.inbox-report:has-text("로드 창 밖 보고")');
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-seq="1"][data-report-focus]');
    const card = page.locator('.conv[data-view="main"] .row.report[data-report-seq="1"]');
    assert.equal(await card.isVisible(), true, "the Report read back from Main's older history is on screen");
    assert.match((await card.textContent()) ?? "", /로드 창 밖 보고/, "it is the Report the Inbox named");
    const row = page.locator('.inbox-report:has-text("로드 창 밖 보고")');
    await page.waitForSelector('.inbox-report:has-text("읽음")');
    assert.match((await row.textContent()) ?? "", /읽음/, "only once drawn is the row read");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 0);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("a report from before the count opens Main without focusing a card", async () => {
  const full = `옛 기록 보고 ${"아주 긴 본문 ".repeat(24)}`.trim();
  // The Ticket list serves only the opening of a long Report, as the core clips it.
  const listed = `${full.slice(0, 157)}...`;
  const fixture = await startConsole({
    tickets: [{ ticketId: "T9", title: "옛 기록", status: "completed", updatedAt: AT, latestReport: { state: "ready", text: listed, receivedAt: AT } }],
    entries: {
      main: [
        {
          id: "old",
          at: AT - 1000,
          kind: "report",
          text: `[report ticket T9] state: ready; reply in thread fake\n${full}`,
          // A record from before the count: nothing in the row names its card.
          report: { state: "ready", text: full, ticketId: "T9" },
        },
      ],
    },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/ticket/T9`, DESKTOP);
  try {
    await page.waitForSelector('.inbox-report:has-text("옛 기록 보고")');
    await page.click('.inbox-report:has-text("옛 기록 보고")');
    await page.waitForSelector('.conv[data-view="main"]');
    // Two frames: the focus pass has run against the cards Main holds.
    await page.evaluate(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      return promise;
    });
    assert.equal(await page.locator('.conv[data-view="main"] .row.report[data-report-focus]').count(), 0, "a row without a place focuses no card");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1, "and the row stays unread, since no card was shown");
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("a new arrival with the same opening as an older identity-less card waits for its own card", async () => {
  const fixture = await startConsole({
    tickets: [{ ticketId: "T1", title: "같은 보고", status: "working", updatedAt: AT, latestReport: { state: "ready", text: "같은 보고", receivedAt: AT, seq: 2 } }],
    entries: {
      main: [
        {
          id: "old",
          at: AT - 1000,
          kind: "report",
          text: "[report ticket T1] state: ready; reply in thread fake\n같은 보고",
          // An earlier Report from before the count; its opening matches the arrival's, but only a place can name the card.
          report: { state: "ready", text: "같은 보고", ticketId: "T1" },
        },
      ],
    },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-ticket="T1"]');
    await page.click('.inbox-report:has-text("같은 보고")');
    // Two frames: the focus pass has run against the cards Main holds.
    await page.evaluate(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      return promise;
    });
    assert.equal(await page.locator('.conv[data-view="main"] .row.report[data-report-focus]').count(), 0, "the older card with the same opening is not the arrival");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1, "the arrival stays unread until its own card is drawn");

    fixture.push("main", [
      {
        id: "new",
        at: AT + 100,
        kind: "report",
        text: "[report ticket T1] state: ready; reply in thread fake\n같은 보고",
        report: { state: "ready", text: "같은 보고", ticketId: "T1", seq: 2, receivedAt: AT },
      },
    ]);
    await page.waitForSelector('.conv[data-view="main"] .row.report[data-report-seq="2"][data-report-focus]');
    await page.waitForSelector('.inbox-report:has-text("읽음")');
    assert.match((await page.locator(".inbox-report").textContent()) ?? "", /같은 보고/, "the arrival is read only after its own card");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 0);
  } finally {
    await context.close();
    await fixture.close();
  }
});
