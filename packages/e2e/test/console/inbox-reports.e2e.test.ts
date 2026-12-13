// An Executor's Report reaches the Inbox as an arrival, and opening it lands on that Report's own document (v29p): the
// core admits the Report to Main, not to the Ticket's Executor transcript, so the document reads its body from Main and
// Main keeps an arrival line that links back to it. The row is read only after the document draws the Report, and the
// marks outlive a reload. The page, host routes and files are real; the core is the console fake, with the report
// entries in Main as production puts them.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, MAIN_IN_RIGHT, openConsole, startConsole } from "./page.ts";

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

const READY = { state: "ready", text: "벤치 B 62% · 08:45 종료 예상", receivedAt: AT, seq: 1 };

test("all interim Reports show full Main content without Inbox arrivals, unread counts or tabs", async () => {
  const text = `Inspect then verify.\n\n${"The finding and its context stay readable. ".repeat(12)}\n\nFinal line stays visible.`;
  const heartbeat = { state: "progress", text, receivedAt: AT, seq: 1, heartbeat: true };
  const later = { ...heartbeat, text: `Later heartbeat.\n\n${text}`, receivedAt: AT + 1000, seq: 7 };
  const note = { state: "progress", text: "Note: inspection found a compatibility risk.\n\nKeep the old path for existing users.", receivedAt: AT + 2000, seq: 8 };
  const fixture = await startConsole({
    tickets: [{ ticketId: "start", title: "Progress work", status: "working", updatedAt: AT, latestReport: heartbeat }],
    entries: { main: [
      { id: "kickoff", at: AT, kind: "report", text: "kickoff relay", report: { ...heartbeat, ticketId: "start" } },
      { id: "later", at: AT + 1000, kind: "report", text: "later relay", report: { ...later, ticketId: "start" } },
      { id: "note", at: AT + 2000, kind: "report", text: "note relay", report: { ...note, ticketId: "start" } },
      ...["idle", "blocked"].map((state, index) => ({ id: state, at: AT + 3000 + index, kind: "report", text: `${state} relay`, report: { state, text: `${state} interim full body`, ticketId: "start", receivedAt: AT + 3000 + index, seq: 10 + index } })),

    ] },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, DESKTOP);
  try {
    // One Ticket's five interim Reports are one card: its lines are behind the fold, and a progress body behind its own.
    const group = page.locator('.conv[data-view="main"] .report-group');
    const progress = group.locator(".report-item");
    const open = async () => {
      const head = group.locator(".report-group-head");
      await head.waitFor();
      if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
      await progress.first().waitFor();
    };
    const body = async (index: number) => {
      const item = progress.nth(index);
      const more = item.locator(".report-item-summary");
      if (await more.count()) await more.click();
      return (await item.textContent()) ?? "";
    };
    await open();
    assert.equal(await progress.count(), 5);
    assert.match(await body(0), /Inspect then verify\.[\s\S]*Final line stays visible\./);
    assert.match(await body(1), /Later heartbeat\.[\s\S]*Final line stays visible\./);
    assert.equal(await progress.nth(0).locator("p").count(), 3, "paragraphs are preserved, not a clipped status line");
    assert.equal(await page.locator('.inbox-ticket-group').count(), 0);
    assert.equal(await page.locator('.inbox-unread-count, .inbox-unread-total').count(), 0);
    assert.equal(await page.locator('.tab-label[data-view^="report:"], .report-open').count(), 0);
    fixture.update("start", { latestReport: later });
    await page.reload();
    await open();
    assert.equal(await page.locator('.inbox-report').count(), 0, "later heartbeats stay excluded after reload");
    fixture.update("start", { latestReport: note });
    await page.reload();
    await open();
    assert.match(await body(2), /compatibility risk\.[\s\S]*Keep the old path/);
    assert.equal(await progress.nth(2).locator("p").count(), 2);
    assert.equal(await page.locator('.inbox-report, .inbox-unread-count, .inbox-unread-total').count(), 0);
    assert.equal(await page.locator('.tab-label[data-view^="report:"], .report-open').count(), 0);
    fixture.update("start", { latestReport: { ...later, seq: 9 } });
    await page.reload();
    await open();
    assert.equal(await page.locator('.inbox-report, .inbox-unread-total').count(), 0, "notes stay excluded after later heartbeats and reload");
    assert.equal(await page.locator('.tab-label[data-view^="report:"]').count(), 0);
    for (const state of ["idle", "blocked"]) {
      fixture.update("start", { latestReport: { state, text: `${state} interim full body`, seq: 10, receivedAt: AT + 3000 } });
      await page.reload();
      await open();
      assert.match((await progress.allTextContents()).join("\n"), new RegExp(`${state} interim full body`));
      assert.equal(await page.locator('.inbox-report, .inbox-unread-total, .report-open, .tab-label[data-view^="report:"]').count(), 0, state);
    }
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("Inbox groups questions without their interim Report body or unread count", async () => {
  const fixture = await startConsole({
    tickets: [{ ticketId: "canonical-key", displayId: "T-11", title: "Main 알림 사이드바 표시", status: "blocked", updatedAt: AT,
      questions: [{ id: "q1", text: "어느 위치인가요?", blocking: true, askedAt: AT - 2 }, { id: "q2", text: "어느 색상인가요?", blocking: false, askedAt: AT - 1 }],
      latestReport: { state: "blocked", text: "A long summary that must not become the group title", receivedAt: AT, seq: 1 } }],
    entries: { main: [{ id: "r1", at: AT, kind: "report", text: "report body", report: { ticketId: "canonical-key", state: "blocked", text: "report body", receivedAt: AT, seq: 1 } }] },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, DESKTOP);
  try {
    const group = page.locator('.inbox-ticket-group[data-inbox-ticket="canonical-key"]');
    await group.waitFor();
    assert.equal(await group.locator(".inbox-ticket-title").textContent(), "T-11 · Main 알림 사이드바 표시");
    assert.equal(await group.locator(".inbox-question-row").count(), 2);
    assert.equal(await group.locator(".inbox-report").count(), 0);
    assert.equal(await group.locator(".inbox-attention-count").textContent(), "답 필요 2");
    assert.equal(await group.locator(".inbox-unread-count").count(), 0);
    assert.doesNotMatch((await group.textContent()) ?? "", /canonical-key|A long summary/);
    assert.equal(await page.locator(".inbox-ticket-group").count(), 1, "the Report is not a second Ticket in 새 도착");
    await group.locator(".inbox-ticket-toggle").click();
    assert.equal(await group.locator(".inbox-ticket-items").count(), 0, "a Ticket can fold without losing its counts");
    assert.equal(await group.locator(".inbox-unread-count").count(), 0);
    await page.locator(".toggle-settings").first().click();
    await page.selectOption(".inbox-group-default", "collapsed");
    await page.click(".settings-back");
    await page.reload();
    await group.waitFor();
    assert.equal(await group.locator(".inbox-ticket-toggle").getAttribute("aria-expanded"), "false", "the default survives a reload");
    await group.locator(".inbox-ticket-toggle").click();
    assert.equal(await group.locator(".inbox-question-row").count(), 2, "the questions remain actionable after reload");
    assert.equal(await group.locator(".inbox-report").count(), 0, "reopening the group does not expose the interim body");
    assert.equal(await page.getAttribute('.inbox-band-toggle', 'aria-expanded'), "false", "handled groups stay folded");
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("a Report arrives in the Inbox, opens as its own document, and is read only once drawn", async () => {
  const fixture = await startConsole({
    tickets: [
      { ticketId: "T1", title: "벤치 B 실행", status: "working", updatedAt: AT, latestReport: READY },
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
          report: { state: "ready", text: "벤치 B 62% · 08:45 종료 예상", ticketId: "T1", picture: table, seq: 1, receivedAt: AT },
        },
      ],
    },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/ticket/T2`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    await page.waitForSelector(".inbox-rows");
    // T2's question and Report stay together in 정할 것; T1 is the one group in 새 도착.
    assert.deepEqual(await page.locator(".inbox-band").allTextContents(), ["정할 것1", "새 도착1안 읽음 1", "›처리됨0"], "the blocking question and the one arrival are listed");
    assert.equal(await page.locator('.inbox-ticket-title:has-text("T-1 · 벤치 B 실행")').count(), 1, "the group uses the short title and sequential alias");
    assert.doesNotMatch((await page.locator('.inbox-report[data-inbox-report="T1"]').textContent()) ?? "", /62%|08:45/, "report prose is not a list title");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1, "only the final Report is unread; the blocking question stays independent");
    await shot(page, "after-inbox");

    // The Ticket's Executor transcript has no Report card, so the row must not pretend one is there.
    assert.equal(await page.locator('.conv[data-view="ticket:T2"] .row.report').count(), 0);

    await page.click('.inbox-report[data-inbox-report="T1"]');
    const doc = page.locator('.report-page[data-report-view="report:T1:1"]');
    await doc.locator(".report-body").waitFor();
    assert.match((await doc.textContent()) ?? "", /벤치 B 62%/, "it is the Report the Inbox named");
    assert.equal(await doc.locator('.report-picture[data-picture="table"] table').count(), 1, "the document draws the Report's picture");
    assert.equal(await page.getAttribute('.tab-label[aria-selected="true"]', "data-view"), "report:T1:1", "in a body tab of its own");
    const arrival = page.locator('.conv[data-view="main"] .report-group[data-report-ticket="T1"]');
    await arrival.waitFor();
    assert.match((await arrival.textContent()) ?? "", /벤치 B 실행|벤치 B/, "Main names the Ticket the Report came from");
    assert.equal(await arrival.locator(".report-picture").count(), 0, "a shut group keeps the Report's body out of the transcript");
    await shot(page, "after-report");

    // Drawing reads a final Report; explicit confirmation handles it.
    await page.waitForFunction(() => document.querySelectorAll('.inbox-report[data-inbox-report="T1"][data-unread="1"]').length === 0);
    await page.click('.location-bar .report-handle');
    await page.waitForFunction(() => document.querySelectorAll('.inbox-report[data-inbox-report="T1"]').length === 0);
    assert.match((await page.locator('.inbox-band:has-text("처리됨")').textContent()) ?? "", /처리됨1/);
    await page.click('.tab-label[data-view="main"]');
    await page.goto(`${fixture.url}#/report/T1/1`);
    await doc.locator('.report-body').waitFor();

    // 'Main 대화로' shows the Report in Main, where the card that holds it opens. Main is the right area's tab here, so
    // the picture is counted in that area's transcript, where the person is reading it.
    await page.click('.location-bar .report-action:has-text("Main 대화로")');
    const focused = page.locator('aside.mainbar .conv[data-view="main"] .report-group[data-report-ticket="T1"] [data-report-focus]');
    await focused.waitFor();
    const transcript = page.locator('aside.mainbar .conv[data-view="main"]');
    assert.equal(await transcript.locator('.report-group[data-report-ticket="T1"] .report-picture').count(), 1, "the group opened itself to show the Report it was asked for");
    assert.equal(await page.locator('.tab-label[data-view="report:T1:1"]').count(), 1, "the final Report document remains available on Main navigation");
    assert.equal(await page.locator('aside.mainbar .tab-label[aria-selected="true"]').getAttribute("data-view"), "main", "Main is now the shown tab of its own area");

    await page.reload();
    await page.waitForSelector(".inbox-rows");
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T1"]').count(), 0, "the handled mark survives the reload");
    assert.match((await page.locator('.inbox-band:has-text("처리됨")').textContent()) ?? "", /처리됨1/);

    fixture.update("T1", { latestReport: { state: "ready", text: "벤치 B 완료 · 9,840/10,000", receivedAt: AT + 5000, seq: 2 } });
    await page.reload();
    await page.waitForSelector('.inbox-report[data-inbox-report="T1"]');
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T1"][data-unread="1"]').count(), 1, "a newer Report than the handled one is fresh again");
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("an arrival's document waits for its own card when an older report is already in Main", async () => {
  // The Ticket summary moves before Main's queue places the entry: the older card is on screen, the newer arrival is
  // already listed. Opening it must not take the older card and mark the newer report read.
  const fixture = await startConsole({
    tickets: [{ ticketId: "T1", title: "벤치 B 실행", status: "working", updatedAt: AT, latestReport: { state: "ready", text: "이전 보고", receivedAt: AT, seq: 1 } }],
    entries: {
      T1: [{ id: "e1", at: AT - 9000, kind: "assistant", text: "running bench B" }],
      main: [
        {
          id: "r1",
          at: AT,
          kind: "report",
          text: "[report ticket T1] state: progress; reply in thread fake\n이전 보고",
          report: { state: "ready", text: "이전 보고", ticketId: "T1", seq: 1, receivedAt: AT },
        },
      ],
    },
  });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector('.conv[data-view="main"] .report-group[data-report-seq="1"]');
    // A newer Report is accepted: the Ticket list sees it first, while Main is busy and has not placed its entry.
    fixture.update("T1", { latestReport: { state: "ready", text: "새 보고", receivedAt: AT + 1000, seq: 2 } });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForSelector('.inbox-report[data-inbox-report="T1"]');
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1);

    await page.click('.inbox-report[data-inbox-report="T1"]');
    const doc = page.locator('.report-page[data-report-view="report:T1:2"]');
    await doc.locator(".report-missing").waitFor();
    assert.equal(await doc.locator(".report-body").count(), 0, "the older card is not drawn as the arrival");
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
    await doc.locator(".report-body").waitFor();
    assert.match((await doc.locator(".report-body").textContent()) ?? "", /새 보고/);
    await page.waitForFunction(() => document.querySelectorAll(".inbox-report[data-unread='1']").length === 0);
    assert.equal(await page.locator(".inbox-report").count(), 1, "a result Report stays, read, until 처리");
    assert.match((await page.locator(".inbox-report").textContent()) ?? "", /읽음/, "and says it was read");
  } finally {
    await context.close();
    await fixture.close();
  }
});

const fillers = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `f${index}`, at: AT + index, kind: "assistant", text: `filler ${index}` }));

test("an arrival beyond Main's loaded window is read back into its document, then shown in Main and read", async () => {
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
    assert.equal(await page.locator('.conv[data-view="main"] .report-group[data-report-ticket="T1"]').count(), 0, "the report starts outside Main's loaded window");

    await page.route("**/api/history?*before=*", (route) => route.fulfill({ status: 503 }), { times: 1 });
    await page.click('.inbox-report[data-inbox-report="T1"]');
    await page.locator(".report-missing").filter({ hasText: "기록을 불러오지 못했습니다" }).waitFor({ timeout: 5000 });
    await page.locator(".report-missing").getByRole("button", { name: "다시 시도" }).click({ timeout: 3000 });
    const doc = page.locator('.report-page[data-report-view="report:T1:1"] .report-body');
    await doc.waitFor();
    assert.match((await doc.textContent()) ?? "", /로드 창 밖 보고/, "the document read the Report back from Main's older history");
    await page.click('.location-bar .report-action:has-text("Main 대화로")');
    await page.waitForSelector('.conv[data-view="main"] .report-group[data-report-ticket="T1"] [data-report-focus]');
    const card = page.locator('.center .conv[data-view="main"] .report-group[data-report-ticket="T1"]');
    assert.equal(await card.isVisible(), true, "Main shows the arrival it read back");
    assert.match((await card.textContent()) ?? "", /T-1.*오래된 보고/, "it is the Report the Inbox named");
    const row = page.locator('.inbox-report[data-inbox-report="T1"]');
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
  const { context, page } = await openConsole(browser, `${fixture.url}#/ticket/T9`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    await page.waitForSelector('.inbox-report[data-inbox-report="T9"]');
    await page.click('.inbox-report[data-inbox-report="T9"]');
    await page.waitForSelector('.conv[data-view="main"]');
    // Two frames: the focus pass has run against the cards Main holds.
    await page.evaluate(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      return promise;
    });
    assert.equal(await page.locator('.conv[data-view="main"] [data-report-focus]').count(), 0, "a row without a place focuses no card");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 1, "and the row stays unread, since no card was shown");
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("a new arrival with the same opening as an older identity-less card waits for its own card in its document", async () => {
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
    await page.waitForSelector('.conv[data-view="main"] .report-group[data-report-ticket="T1"]');
    await page.click('.inbox-report[data-inbox-report="T1"]');
    const doc = page.locator('.report-page[data-report-view="report:T1:2"]');
    await doc.locator(".report-missing").waitFor();
    assert.equal(await doc.locator(".report-body").count(), 0, "the older card with the same opening is not the arrival");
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
    await doc.locator(".report-body").waitFor();
    await page.waitForSelector('.inbox-report:has-text("읽음")');
    assert.match((await page.locator('.inbox-ticket-group[data-inbox-ticket="T1"]').textContent()) ?? "", /같은 보고/, "the arrival stays in its Ticket group after its own card is read");
    assert.equal(await page.locator(".inbox-report[data-unread='1']").count(), 0);
  } finally {
    await context.close();
    await fixture.close();
  }
});
