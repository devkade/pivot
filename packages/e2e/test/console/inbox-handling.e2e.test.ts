// The Inbox's handling rules on the real page, against the fake core that keeps the marks: one row per Ticket in v29p's
// bands (정할 것, 새 도착, 처리됨), final Reports read but kept
// until its document's 확인함, the 처리됨 band with undo, and a question put away under 나중에. The owner asked for these
// shots at 1440 (light and dark) and 390 (PIVOT_REPORT_SCREENSHOT_DIR).
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleFixture } from "./page.ts";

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

for (const viewport of [DESKTOP, PHONE]) {
  test(`${viewport.width} wide: an empty sidebar Inbox has no completion message; the centre summary stays`, async () => {
    const fixtureServer = await startConsole({ tickets: [], entries: { main: [] } });
    const { context, page } = await openConsole(browser, `${fixtureServer.url}#/new`, viewport);
    try {
      await page.waitForSelector('.new-tab-note');
      if (viewport.width === PHONE.width) await page.click('.drawer-left-toggle');
      await page.waitForSelector('.sidebar .inbox-rows');
      assert.equal(await page.locator('.sidebar .inbox-row').count(), 0);
      assert.equal(await page.locator('.sidebar .inbox-empty').count(), 0);
      assert.equal(await page.locator('.sidebar').getByText('모두 처리했습니다.', { exact: true }).count(), 0);
      assert.equal(await page.locator('.new-tab-note').textContent().then((text) => text?.trim()), 'Inbox를 모두 처리했습니다');
    } finally {
      await context.close();
      await fixtureServer.close();
    }
  });
}

const READY = { state: "ready", text: "PR #392 열림, 체크 통과", receivedAt: AT, seq: 4 };

const fixture = {
  tickets: [
    { ticketId: "T1", title: "벤치 B", status: "working", updatedAt: AT, latestReport: { state: "ready", text: "벤치 B 62% · 08:45 종료 예상", receivedAt: AT - 1_800_000, seq: 1 } },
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
      { id: "r1", at: AT - 1_800_000, kind: "report", text: "[report ticket T1] state: ready\n벤치 B 62% · 08:45 종료 예상", report: { state: "ready", text: "벤치 B 62% · 08:45 종료 예상", ticketId: "T1", receivedAt: AT - 1_800_000, seq: 1 } },
    ],
  },
};

test("the Inbox groups final Reports and questions by Ticket, and 확인함 handles a result without messaging Main", async () => {
  const fixtureServer = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, DESKTOP);
  const handledBand = async () => (await page.locator('.inbox-band:has-text("처리됨")').textContent()) ?? "";
  try {
    await page.waitForSelector(".inbox-rows");
    assert.equal(await page.locator(".inbox-ticket-group").count(), 4, "one active group per Ticket");
    assert.equal(await page.locator(".inbox-row").count(), 4, "questions and Reports stay together inside their groups");
    const bands = (await page.locator(".inbox-band").allTextContents()).join("|");
    assert.match(bands, /정할 것2/, "the blocking question and the open one");
    assert.match(bands, /새 도착2안 읽음 2/, "the two Reports share one unread count");
    assert.equal(await page.locator('.inbox-unread-total').textContent(), '안 읽음 2');
    for (const id of ['T1', 'T2']) {
      assert.equal(await page.locator(`[data-inbox-ticket="${id}"] .inbox-unread-count`).count(), 0, 'arrival groups do not repeat unread badges');
      assert.equal(await page.locator(`[data-inbox-ticket="${id}"] .inbox-ticket-counts`).count(), 0, 'no empty metadata line');
    }
    await page.locator('[data-inbox-ticket="T1"] .inbox-ticket-toggle').click();
    assert.equal(await page.locator('.inbox-unread-total').textContent(), '안 읽음 2', 'folding does not change the total');
    await page.locator('[data-inbox-ticket="T1"] .inbox-ticket-toggle').click();
    assert.deepEqual(await page.locator(".inbox-question-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-inbox-question"))), ["question:T3:q1", "question:T4:q2"], "the blocking question first");

    // A final Report is read on opening, then handled by confirmation.
    await page.click('.inbox-report[data-inbox-report="T1"] .inbox-open');
    await page.waitForSelector('.report-page[data-report-view="report:T1:1"] .report-body');
    await page.click('.location-bar .report-handle');
    await page.waitForFunction(() => document.querySelectorAll('.inbox-report[data-inbox-report="T1"]').length === 0);
    assert.match(await handledBand(), /처리됨1/);
    assert.equal(await page.locator('.inbox-unread-total').textContent(), '안 읽음 1', 'confirming a final Report updates the aggregate');

    // What was handled sits behind 처리됨, folded as the Ticket list's 종료 is: it cannot be handled again, so the list is
    // there to look back through, and it carries no undo.
    assert.equal(await page.locator(".inbox-handled").count(), 0, "처리됨 opens folded");
    assert.equal(await page.getAttribute('.inbox-band-toggle:has-text("처리됨")', "aria-expanded"), "false");
    await page.click('.inbox-band-toggle:has-text("처리됨")');
    const handled = page.locator('.inbox-handled[data-inbox-handled="handled:T1"]');
    await handled.waitFor();
    assert.equal(await handled.getAttribute("data-how"), "read", "the row says how it was handled");
    assert.equal(await handled.getByRole("button", { name: /되돌리기/ }).count(), 0, "a handled Report offers no undo");
    await page.click('.inbox-band-toggle:has-text("처리됨")');
    await page.waitForFunction(() => document.querySelectorAll(".inbox-handled").length === 0);
    assert.equal(await page.getAttribute('.inbox-band-toggle:has-text("처리됨")', "aria-expanded"), "false", "and folds again");

    // A result Report stays, read, until its document's 확인함.
    await page.click('.inbox-report[data-inbox-report="T2"] .inbox-open');
    await page.waitForSelector('.report-page[data-report-view="report:T2:4"] .report-body');
    await page.waitForFunction(() => document.querySelectorAll('.inbox-report[data-inbox-report="T2"][data-unread="1"]').length === 0);
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T2"]').count(), 1, "a result Report stays after opening");
    assert.equal(await page.locator('.inbox-unread-total').count(), 0, 'read result remains an arrival without an unread badge');
    assert.equal(await page.locator(".inbox-report .inbox-action").count(), 0, "a Report row has no 처리 of its own: the document holds it");
    const sentBeforeRead = fixtureServer.sent.length;
    const handleRequest = page.waitForRequest((request) => request.url().includes("/inbox/") && request.url().includes("/handle") && request.method() === "POST");
    await page.click(".location-bar .report-handle");
    await page.waitForFunction(() => document.querySelectorAll('.inbox-report[data-inbox-report="T2"]').length === 0);
    assert.match(await handledBand(), /처리됨2/, "the handled Report is counted even while the band is folded");
    await page.click('.inbox-band-toggle:has-text("처리됨")');
    await page.waitForSelector('.inbox-handled[data-inbox-handled="handled:T2"]');
    assert.equal(await page.locator('.inbox-handled[data-inbox-handled="handled:T2"]').getAttribute("data-how"), "read");
    const confirmed = await handleRequest;
    assert.equal(confirmed.postDataJSON().how, "read");
    assert.match(confirmed.url(), /\?mark=1$/, "확인함 asks for the one mark its own write leaves, not the whole Inbox");
    assert.equal(fixtureServer.sent.length, sentBeforeRead, "확인함 sends nothing to Main");
    // The check ends the document it was pressed on: the Report left the Inbox, so its tab closes and Main comes forward.
    assert.equal(await page.locator('.report-page[data-report-view="report:T2:4"]').count(), 0, "the document closes");
    assert.equal(await page.locator('.body-tabs .tab-label[aria-selected="true"]').textContent(), "Main", "and Main comes forward");
    assert.equal(await page.locator(".location-bar .report-handle").count(), 0, "a handled Report offers no second 확인함");
    // The handled row keeps the Report's place: from it the document opens again, and from the document its Ticket's session.
    await page.click('.inbox-handled[data-inbox-handled="handled:T2"] .inbox-open');
    await page.waitForSelector('.report-page[data-report-view="report:T2:4"] .report-body');
    await page.click('.location-bar .report-action:has-text("Ticket 세션으로")');
    await page.waitForSelector('.conv[data-view="ticket:T2"]');

    // A question can be put away under 나중에, still unanswered, and brought back.
    await page.click('.inbox-question-row:has-text("staging DB 비밀번호") .inbox-action');
    await page.waitForFunction(() => document.querySelectorAll(".inbox-aside").length === 1);
    assert.equal(await page.locator(".inbox-aside").count(), 1, "나중에 holds the set-aside question");
    await page.locator(".inbox-aside summary").click();
    assert.match((await page.locator(".inbox-aside").textContent()) ?? "", /staging DB 비밀번호/);
    await page.click(".inbox-aside .inbox-question-row .inbox-action");
    await page.waitForFunction(() => document.querySelectorAll(".inbox-aside").length === 0);
    assert.match((await page.locator(".inbox-band").allTextContents()).join("|"), /정할 것2/, "the question is back where it was");

    // The marks are the core's: a reload reads the same list.
    await page.reload();
    await page.waitForSelector(".inbox-rows");
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T1"]').count(), 0, "the confirmed final Report stays handled: there is no undo");
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T2"]').count(), 0, "the handled result Report is still gone");
    assert.match(await handledBand(), /처리됨2/, "both are counted under 처리됨");
  } finally {
    await context.close();
    await fixtureServer.close();
  }
});

test("Korean-layout E confirms a Report and Alt+M focuses Main while editing and composition stay guarded", async () => {
  const fixtureServer = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, DESKTOP);
  const handles: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/handle")) handles.push(request.postDataJSON());
  });
  try {
    await page.waitForSelector(".inbox-rows");
    await page.locator('.frame .inbox-rows').focus();
    await page.keyboard.press("e");
    assert.equal(handles.length, 0, "Main has no Report target");
    // Alt+M, typed by a Korean keyboard's KeyM, takes the person to Main's composer where Main already is.
    await page.evaluate(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ㅡ", code: "KeyM", altKey: true, bubbles: true })));
    await page.waitForFunction(() => document.activeElement?.closest('.composer[data-view="main"]') !== null);
    await page.click('.inbox-report[data-inbox-report="T2"] .inbox-open');
    await page.waitForSelector('.report-page[data-report-view="report:T2:4"] .report-body');
    await page.evaluate(async () => {
      for (const tag of ["input", "textarea", "div"]) {
        const field = document.createElement(tag);
        if (tag === "div") field.contentEditable = "true";
        document.body.append(field);
        field.focus();
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "ㄷ", code: "KeyE", bubbles: true }));
        field.remove();
      }
      const button = document.querySelector<HTMLButtonElement>(".location-bar .report-handle")!;
      button.focus();
      for (const guard of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }]) {
        button.dispatchEvent(new KeyboardEvent("keydown", { key: "ㄷ", code: "KeyE", bubbles: true, ...guard }));
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    await page.locator('.inbox-question-row .inbox-open').first().focus();
    await page.keyboard.press("e");
    assert.equal(handles.length, 0, "a focused question must not fall back to the open result");
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T2"]').count(), 1);
    await page.locator('.location-bar .report-handle').focus();
    const request = page.waitForRequest((request) => request.url().includes("/api/inbox/T2/handle") && request.method() === "POST");
    await page.evaluate(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ㄷ", code: "KeyE", bubbles: true, cancelable: true })));
    assert.deepEqual((await request).postDataJSON(), { how: "read", report: { seq: 4, receivedAt: AT } });
    assert.equal(handles.length, 1, "only the positive E press sent a handle request");
    await page.waitForFunction(() => document.querySelector('.inbox-report[data-inbox-report="T2"]') === null);
    assert.equal(await page.locator('.report-page[data-report-view="report:T2:4"]').count(), 0);
    assert.equal(await page.locator('.body-tabs .tab-label[aria-selected="true"]').textContent(), "Main");
    assert.match(await page.locator('[role="status"]').allTextContents().then((texts) => texts.join(" ")), /확인함 · Main에 보내지 않았습니다/);
    assert.equal(fixtureServer.sent.length, 0, "confirmation sends no message to Main");
    assert.equal(await page.locator('.inbox-question-row').count(), 2, "questions remain open");
  } finally {
    await context.close();
    await fixtureServer.close();
  }
});

test("E prefers a focused Inbox result over a different open Report", async () => {
  const second = { ticketId: "T5", title: "Second result", status: "completed", updatedAt: AT + 1, latestReport: { ...READY, seq: 5, receivedAt: AT + 1 } };
  const fixtureServer = await startConsole({ ...fixture, tickets: [...fixture.tickets, second] });
  const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, DESKTOP);
  try {
    await page.click('.inbox-report[data-inbox-report="T2"] .inbox-open');
    await page.waitForSelector('.report-page[data-report-view="report:T2:4"] .report-body');
    await page.locator('.inbox-report[data-inbox-report="T5"] .inbox-open').focus();
    const request = page.waitForRequest((request) => request.url().includes("/api/inbox/T5/handle") && request.method() === "POST");
    await page.keyboard.press("e");
    assert.deepEqual((await request).postDataJSON(), { how: "read", report: { seq: 5, receivedAt: AT + 1 } });
    await page.waitForFunction(() => document.querySelector('.inbox-report[data-inbox-report="T5"]') === null);
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T2"]').count(), 1, "the other result stays unhandled");
    assert.equal(await page.locator('.body-tabs .tab-label[aria-selected="true"]').textContent(), "Main", "focused-row confirmation keeps the existing Main navigation");
    assert.equal(fixtureServer.sent.length, 0);
  } finally {
    await context.close();
    await fixtureServer.close();
  }
});

test("a follow-up from a Report's document handles that Report while another is opened", async () => {
  const fixtureServer = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector(".inbox-rows");
    // The person opens the Ready Report: its document's composer asks Main for follow-up work about it.
    await page.click('.inbox-report[data-inbox-report="T2"] .inbox-open');
    await page.waitForSelector('.report-page[data-report-view="report:T2:4"] .report-body');
    assert.match((await page.locator('.composer[data-view="report:T2:4"] .composer-head').textContent()) ?? "", /T-2 · Report #4/, "the composer names the Report it answers");

    const outer = page.locator('.report-page[data-report-view="report:T2:4"] .composer');
    assert.equal(await outer.evaluate((form) => getComputedStyle(form).borderTopWidth), "0px");
    assert.equal(await outer.evaluate((form) => getComputedStyle(form.parentElement!).backgroundColor), "rgba(0, 0, 0, 0)");
    assert.equal(await outer.locator(".composer-hints").count(), 0, "the report composer shows no shortcut hint");
    assert.ok(await outer.locator(".composer-input").isVisible());

    // Main is busy with the message; while it waits, the person opens another Report.
    fixtureServer.say.hold();
    const sayRequest = page.waitForRequest((request) => request.url().endsWith("/api/say") && request.method() === "POST");
    const field = page.locator('.composer[data-view="report:T2:4"] .composer-input');
    await field.fill("운영 반영 전에 로그 예시도 추가해 줘");
    await field.press("Enter");
    assert.equal((await sayRequest).postDataJSON().ticketId, "T2", "Main hears the message about that Ticket");
    await page.click('.inbox-report[data-inbox-report="T1"] .inbox-open');
    await page.waitForSelector('.report-page[data-report-view="report:T1:1"] .report-body');
    fixtureServer.say.release();

    // T2 leaves because the follow-up handled it. T1 stays read, not handled.
    await page.click('.inbox-band-toggle:has-text("처리됨")');
    await page.waitForFunction(() => document.querySelectorAll(".inbox-handled").length === 1);
    assert.equal(await page.locator('.inbox-handled[data-inbox-handled="handled:T2"]').getAttribute("data-how"), "reply", "the follow-up handled its original Report");
    assert.equal(await page.locator('.inbox-report[data-inbox-report="T1"]').count(), 1, "opening another final Report does not handle it");
  } finally {
    await context.close();
    await fixtureServer.close();
  }
});

// #401's data: the deploy sweep handled a backlog in one batch, so every row carries one `at`; the Ticket ids are the
// real 16 characters and the titles are long. Enough rows to overflow the Inbox column, which is what made the flex
// children shrink below their content and draw over the next row.
const SWEEP_AT = AT + 60_000;
const SWEEP_ROWS = Array.from({ length: 40 }, (_, index) => {
  const ticketId = `005a${(40 - index).toString(16).padStart(12, "0")}`;
  const receivedAt = AT - index * 1000;
  const text = `Research done, ${index + 1}: report.md in the Ticket worktree names every manifest and its trial run`;
  return { ticketId, receivedAt, seq: index + 1, text };
});
const sweepFixture = {
  tickets: SWEEP_ROWS.map(({ ticketId, receivedAt, seq, text }) => ({
    ticketId,
    title: `벤치 ${ticketId} 결과 정리와 다음 단계`,
    status: "completed",
    updatedAt: receivedAt,
    latestReport: { state: "ready", text, receivedAt, seq },
  })),
  entries: {},
  inbox: Object.fromEntries(
    SWEEP_ROWS.map(({ ticketId, receivedAt, seq, text }) => [
      ticketId,
      { seen: { seq, receivedAt }, handled: { seq, receivedAt, state: "ready", text, at: SWEEP_AT, how: "bulk" } },
    ]),
  ),
} satisfies ConsoleFixture;

test("a swept backlog's handled rows fit their content and order by Report at 1440 and 1280 (#401)", async () => {
  const fixtureServer = await startConsole(sweepFixture);
  try {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
    ] as const) {
      const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, viewport);
      try {
        await page.click('.inbox-band-toggle:has-text("처리됨")');
        await page.waitForSelector(".inbox-handled");
        assert.equal(await page.locator(".inbox-handled").count(), 40, "one row per handled Report");

        const boxes = await page.locator(".inbox-handled").evaluateAll((rows) =>
          rows.map((row) => {
            const rect = row.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom };
          }),
        );
        for (let index = 1; index < boxes.length; index += 1) {
          assert.ok(boxes[index]!.top >= boxes[index - 1]!.bottom - 0.5, `row ${index} is drawn below row ${index - 1}, not over it`);
        }
        const fits = await page.locator(".inbox-handled").evaluateAll((rows) =>
          rows.map((row) => {
            const content = row.querySelector(".inbox-open");
            return { row: row.getBoundingClientRect().height, content: content?.getBoundingClientRect().height ?? 0 };
          }),
        );
        for (const [index, fit] of fits.entries()) assert.ok(fit.row + 0.5 >= fit.content, `row ${index} is tall enough for its lines`);

        const metas = await page.locator(".inbox-handled .inbox-meta").evaluateAll((nodes) =>
          nodes.map((node) => ({ height: node.getBoundingClientRect().height, overflow: getComputedStyle(node).overflowX, ellipsis: getComputedStyle(node).textOverflow })),
        );
        for (const meta of metas) {
          assert.ok(meta.height < 20, "the meta line stays one line");
          assert.equal(meta.overflow, "hidden", "long metadata stays within its row");
          assert.equal(meta.ellipsis, "ellipsis", "long metadata is visibly truncated");
        }
        assert.deepEqual(
          await page.locator(".inbox-handled").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-inbox-handled"))),
          SWEEP_ROWS.map((row) => `handled:${row.ticketId}`),
          "one handled time orders by the Report's arrival, newest first",
        );
      } finally {
        await context.close();
      }
    }
  } finally {
    await fixtureServer.close();
  }
});

test("the handled backlog's screenshots at 1440 light and dark and 1280 light (#401)", async () => {
  if (process.env.PIVOT_REPORT_SCREENSHOT_DIR === undefined) return;
  const fixtureServer = await startConsole(sweepFixture);
  try {
    for (const [name, viewport, media] of [
      ["handled-light-1440", { width: 1440, height: 900 }, { colorScheme: "light" as const }],
      ["handled-dark-1440", { width: 1440, height: 900 }, { colorScheme: "dark" as const }],
      ["handled-light-1280", { width: 1280, height: 800 }, { colorScheme: "light" as const }],
    ] as const) {
      const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, viewport, media);
      try {
        await page.click('.inbox-band-toggle:has-text("처리됨")');
        await page.waitForSelector(".inbox-handled");
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.evaluate(() => {
          const drawn = Promise.withResolvers<undefined>();
          requestAnimationFrame(() => requestAnimationFrame(() => drawn.resolve(undefined)));
          return drawn.promise;
        });
        await shot(page, name);
      } finally {
        await context.close();
      }
    }
  } finally {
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

test("on the phone, 확인함 works from the open Inbox drawer: E handles the focused row and Main comes forward", async () => {
  const fixtureServer = await startConsole(fixture);
  const { context, page } = await openConsole(browser, `${fixtureServer.url}#/main`, PHONE);
  try {
    await page.waitForSelector(".conv-rows", { state: "attached" });
    await page.click(".drawer-left-toggle");
    await page.waitForSelector('.inbox-rows [data-inbox-report="T2"]');
    await page.locator('[data-inbox-report="T2"] .inbox-open').focus();
    const handleRequest = page.waitForRequest((request) => request.url().includes("/inbox/T2/handle") && request.method() === "POST");
    await page.keyboard.press("e");
    const confirmed = await handleRequest;
    assert.equal(confirmed.postDataJSON().how, "read");
    assert.match(confirmed.url(), /\?mark=1$/, "the same one-mark answer the desktop asks for");
    await page.waitForSelector('.inbox-rows [data-inbox-report="T2"]', { state: "detached" });
    assert.equal(await page.locator('.command-palette:not([hidden])').count(), 0, "E did not fall through to another action");
    assert.equal(await page.locator(".main-tab").count(), 1, "Main comes forward, as it does on the desktop");
    assert.equal(await page.locator('.phone-item .conv[data-view="main"]').count(), 1, "and it is the centre's own tab");
  } finally {
    await context.close();
    await fixtureServer.close();
  }
});
