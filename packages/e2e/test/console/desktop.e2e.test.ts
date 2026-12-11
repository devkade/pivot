// The v29p desktop frame: three columns, centre tabs, sidebar folding and resizing, and narrow overlays.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, startConsole, type ConsoleServer, type FakeEntry, type Viewport } from "./page.ts";

function turns(prefix: string, count: number): FakeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}.${i + 1}`,
    at: 1_000_000 + i * 1000,
    kind: i % 2 === 0 ? "user" : "assistant",
    text: `${prefix} entry ${i + 1}: ${"a sentence long enough to wrap onto a second line in a sidebar. ".repeat(2)}`,
  }));
}

const WIDE: Viewport = { width: 1440, height: 900 };
const LAPTOP: Viewport = { width: 1280, height: 800 };
const MAIN_CONV = '.conv[data-view="main"]';
const MAIN_INPUT = '.composer[data-view="main"] .composer-input';

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: Date.now() },
      { ticketId: "T3", title: "Write the notes", status: "working", updatedAt: Date.now() },
      { ticketId: "T2", title: "An earlier report", status: "completed", updatedAt: Date.now() - 86_400_000 },
    ],
    // Main's newest answer carries usage, so the tab's line under the composer has numbers to show.
    entries: {
      main: turns("main", 30).map((entry, at) =>
        at === 29
          ? { ...entry, kind: "assistant", model: "anthropic/claude", thinkingLevel: "medium", usage: { input: 2, output: 70, cacheRead: 27_000, cacheWrite: 289, totalTokens: 27_361, cost: 0.009 } }
          : entry,
      ),
      T1: turns("ticket", 6),
      T3: turns("notes", 4),
    },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

test("Main is a plain accent row that still opens the centre tab", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    const main = page.locator(".lnav");
    assert.equal(await main.getAttribute("title"), "Main 중앙 탭 열기");
    assert.equal(await main.locator(".lnav-hint").textContent(), "↗");
    assert.equal(await main.locator(".text-brand").count(), 1);
    assert.equal(await main.evaluate((element) => getComputedStyle(element).boxShadow), "none");
    await main.click();
    await page.waitForSelector('.lnav[aria-current="page"]');
    assert.equal(await page.locator('.body-tabs [role="tab"][aria-selected="true"]').textContent().then((text) => text?.includes("Main")), true);
  } finally {
    await context.close();
  }
});

// The body's tab strip in the bar above the body.
const BODY_TAB = '.body-tabs [role="tab"]';
const BODY_TAB_SELECTED = '.body-tabs [role="tab"][aria-selected="true"]';
const tabNames = (page: Page) => page.locator(BODY_TAB).allTextContents();
const selectedTab = (page: Page) => page.locator(`${BODY_TAB}[aria-selected="true"]`).textContent();

/** The key of the first row of Main's transcript whose bottom is below its top edge: the line being read. */
const mainReadingRow = (page: Page) =>
  page.evaluate((conv) => {
    const scroller = document.querySelector(`${conv} .conv-scroller`)!;
    const top = scroller.getBoundingClientRect().top;
    return [...document.querySelectorAll(`${conv} .conv-rows > [data-row-key]`)].find((node) => node.getBoundingClientRect().bottom > top + 1)?.getAttribute("data-row-key");
  }, MAIN_CONV);

test("the sidebar foot keeps the brand, the instance, the theme and settings on one line", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.waitForSelector(".lfoot .brand");
    const centers = await page.evaluate(() => {
      const center = (selector: string) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect();
        return Math.round(rect.top + rect.height / 2);
      };
      return [".lfoot .brand", ".lfoot .identity", ".lfoot .toggle-theme", ".lfoot .toggle-settings"].map(center);
    });
    assert.ok(Math.max(...centers) - Math.min(...centers) <= 1, `one line, not stacked: ${centers.join(", ")}`);
    assert.equal(await page.locator(".lfoot .wsrow").count(), 0, "the desktop's foot is a single row");
    assert.equal(await page.locator(".lfoot .toggle-jobs").count(), 0, "and carries no job icon");
  } finally {
    await context.close();
  }
});

for (const viewport of [WIDE, LAPTOP]) {
  test(`${viewport.width} wide: Main opens as a centre tab and the new-tab button opens a new document`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      assert.deepEqual(await tabNames(page), ["T-1 · Fix the build"]);
      await page.click('.sidebar .ws-item:has-text("Main")');
      assert.equal(new URL(page.url()).hash, "#/main");
      assert.deepEqual(await tabNames(page), ["T-1 · Fix the build", "Main"]);
      assert.equal(await selectedTab(page), "Main");
      const mainInput = page.locator('.body .composer[data-view="main"] .composer-input');
      const focusedMain = () => page.waitForFunction(() => document.activeElement?.closest('.body .composer[data-view="main"]') !== null);
      await focusedMain();
      await mainInput.fill("a Main draft kept intact");
      await mainInput.evaluate((node) => (node as HTMLTextAreaElement).setSelectionRange(2, 7));
      await page.click('.tab-label[data-view="ticket:T1"]');
      await page.click('.tab-label[data-view="main"]');
      await focusedMain();
      assert.deepEqual(await mainInput.evaluate((node) => { const input = node as HTMLTextAreaElement; return [input.value, input.selectionStart, input.selectionEnd]; }), ["a Main draft kept intact", 2, 7], "selecting Main restores focus without replacing its draft or caret");
      assert.ok(await page.isVisible('main.body .conv[data-view="main"]'));
      // Main's tab takes Main's column's place: one conversation on screen, not the same one twice.
      assert.equal(await page.isVisible('aside[aria-label="Main"]'), false, "the column folds when Main opens as a tab");
      assert.equal(await page.getAttribute(".tabbar .toggle-main", "aria-expanded"), "false");
      // The tab carries the same usage line a Ticket's session draws…
      assert.match((await page.textContent("main.body .usage")) ?? "", /↑2 ↓70 R27k W289.*적중률.*\$0\.009/, "Main's own tokens, cost and context use, under its composer");
      // …and its field is as wide as the session above it, so the composer and the messages line up edge to edge.
      const edges = await page.evaluate(() => {
        const frame = document.querySelector("main.body .composer-frame")!.getBoundingClientRect();
        const column = document.querySelector("main.body .conv-column")!.getBoundingClientRect();
        return [Math.round(frame.left), Math.round(frame.right), Math.round(column.left), Math.round(column.right)];
      });
      assert.deepEqual(edges.slice(0, 2), edges.slice(2), "the composer's edges are the transcript column's");
      // A person who wants the column as well opens it, and clicking the tab again leaves their choice alone.
      await page.click(".tabbar .toggle-main");
      assert.ok(await page.isVisible('aside.mainbar .conv[data-view="main"]'));
      await page.click('.body-tabs .tab-label[data-view="main"]');
      assert.equal(await page.isVisible('aside.mainbar .conv[data-view="main"]'), true, "their own column outlives a click on the tab");
      await focusedMain();
      await page.click(".main-center");
      assert.deepEqual(await tabNames(page), ["T-1 · Fix the build", "Main"]);
      await page.click(".tab-add");
      assert.equal(new URL(page.url()).hash, "#/new");
      assert.equal(await selectedTab(page), "새 탭");
      assert.ok(await page.isVisible(".new-tab"));
      // The new tab's third way in is Main itself, and it opens Main's own tab.
      assert.deepEqual(await page.locator(".new-tab .new-tab-action").allTextContents(), ["새 도착 보고 열기", "정할 것 열기", "Main"]);
      await page.click('.new-tab .new-tab-action:has-text("Main")');
      assert.equal(new URL(page.url()).hash, "#/main");
      assert.equal(await selectedTab(page), "Main", "the new tab's Main opens Main in the centre");
      await focusedMain();
      assert.equal(await mainInput.inputValue(), "a Main draft kept intact");
      await page.reload();
      await page.waitForSelector('main.body .conv[data-view="main"]');
      assert.ok((await tabNames(page)).includes("Main"), "explicit Main tabs are restored");
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: hiding and showing Main keeps its draft and its reading position`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      await page.fill(MAIN_INPUT, "a note for Main");
      await page.evaluate((conv) => {
        const scroller = document.querySelector(`${conv} .conv-scroller`)!;
        const row = document.querySelector(`${conv} .conv-rows > [data-row-key="main.21"]`)!;
        scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      }, MAIN_CONV);
      assert.equal(await mainReadingRow(page), "main.21");
      assert.equal(await page.locator(MAIN_INPUT).evaluate((node) => {
        const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, altKey: true, code: "KeyM" });
        node.dispatchEvent(event);
        return event.defaultPrevented;
      }), false, "Option+M does not steal text input");
      await page.focus(".toggle-main");
      await page.keyboard.press("Alt+KeyM");
      assert.equal(await page.isVisible('aside[aria-label="Main"]'), false, "Alt+M hides Main");
      assert.equal(await page.getAttribute(".toggle-main", "aria-expanded"), "false");
      await page.click(".toggle-main");
      assert.ok(await page.isVisible('aside[aria-label="Main"]'), "the title bar's toggle shows it again");
      assert.equal(await page.inputValue(MAIN_INPUT), "a note for Main");
      assert.equal(await mainReadingRow(page), "main.21");
      await page.keyboard.press("Alt+KeyM");
      assert.equal(await page.isVisible('aside[aria-label="Main"]'), false, "Alt+M hides Main again");
      await page.click(".toggle-main");
      assert.ok(await page.isVisible('aside[aria-label="Main"]'));
      assert.equal(await page.inputValue(MAIN_INPUT), "a note for Main");
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: there is no bottom panel; settings is a full page and the job list is the right sidebar's tab`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      assert.equal(await page.locator("#panel").count(), 0, "no bottom panel is drawn");
      assert.equal(await page.locator('section[aria-label="패널"]').count(), 0);
      assert.equal(await page.locator(".toggle-panel").count(), 0, "and no control opens one");
      const hash = new URL(page.url()).hash;

      // The sidebar's settings button opens the full page; Escape returns to exactly the view it covered.
      await page.click(".toggle-settings");
      await page.waitForSelector(".settings-page");
      assert.ok(await page.isVisible('.settings-page [aria-labelledby="settings-models"]'));
      assert.ok(await page.isVisible('.settings-page [aria-labelledby="settings-extensions"]'));
      await page.keyboard.press("Escape");
      await page.waitForSelector(".settings-page", { state: "detached" });
      assert.equal(new URL(page.url()).hash, hash, "the same view, the same URL");

      // Cmd/Ctrl+, opens the same page.
      await page.keyboard.press("Control+Comma");
      await page.waitForSelector(".settings-page");
      await page.click(".settings-back");
      await page.waitForSelector(".settings-page", { state: "detached" });
      assert.equal(await page.textContent(BODY_TAB_SELECTED), "T-1 · Fix the build", "the same tab");

      // The job list is the right sidebar's second tab, as the Ticket list is the left sidebar's: the palette's row shows
      // that sidebar on it, the centre's tabs do not change, and Main's tab is one click back. The foot no longer carries
      // a job icon of its own.
      await page.click(".left-tickets");
      await page.click('.sidebar .nav-item:has-text("Write the notes")');
      await page.click('.sidebar .nav-item:has-text("Fix the build")');
      await page.keyboard.press("Alt+KeyM");
      await page.waitForSelector('aside[aria-label="Main"]', { state: "hidden" });
      assert.equal(await page.locator(".toggle-jobs").count(), 0, "the sidebar foot has no job icon");
      await page.keyboard.press("ControlOrMeta+KeyK");
      await page.fill(".palette-query", "작업 목록");
      await page.keyboard.press("Enter");
      await page.waitForSelector('aside[aria-label="Main"] .jobs-pane');
      assert.ok(await page.isVisible('aside[aria-label="Main"] .jobs-pane'), "the right sidebar shows the job list");
      assert.equal(await page.getAttribute(".right-jobs", "aria-pressed"), "true");
      assert.equal(await page.getAttribute(".right-main", "aria-pressed"), "false");
      assert.deepEqual(await tabNames(page), ["T-1 · Fix the build", "T-2 · Write the notes"], "no body tab is added");
      assert.equal(await page.locator('aside[aria-label="Main"] .conv[data-view="main"]').count(), 0, "Main's conversation gives way");
      await page.click(".right-main");
      assert.equal(await page.getAttribute(".right-main", "aria-pressed"), "true");
      assert.ok(await page.isVisible('aside[aria-label="Main"] .conv[data-view="main"]'), "Main's own tab is one click back");
      assert.equal(await page.locator('aside[aria-label="Main"] .jobs-pane').count(), 0);
    } finally {
      await context.close();
    }
  });
}

for (const width of [1440, 1280, 1100]) {
  test(`${width} wide: 넓게 keeps Main beside the centre and removes its resize gutter`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 900 });
    try {
      const main = page.locator("aside.mainbar");
      const before = await main.evaluate((node) => node.getBoundingClientRect().width);
      assert.equal(await page.locator('.gutter[data-gutter="main"]').count(), 1);
      await page.click(".mainbar-wide");
      assert.equal(await page.textContent(".mainbar-wide"), "기본");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      const wide = await main.evaluate((node) => node.getBoundingClientRect().width);
      assert.ok(Math.abs(wide - Math.min(620, width * 0.46)) < 1);
      assert.equal(await page.locator('.gutter[data-gutter="main"]').count(), 0);
      assert.ok(await page.isVisible('.conv[data-view="ticket:T1"]'));
      assert.equal(await page.locator("main.body").evaluate((node) => node.closest("[inert]") === null), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.click(".mainbar-wide");
      assert.equal(await main.evaluate((node) => node.getBoundingClientRect().width), before);
      assert.equal(await page.locator('.gutter[data-gutter="main"]').count(), 1);
    } finally {
      await context.close();
    }
  });
}
const mainWidth = (page: Page) => page.locator("aside.mainbar").evaluate((node) => node.getBoundingClientRect().width);
for (const viewport of [WIDE, LAPTOP]) {
  test(`${viewport.width} wide: widening and restoring Main keeps its draft, its reading position and the selected Ticket tab`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      await page.click(".left-tickets");
      await page.click('.sidebar .nav-item:has-text("Write the notes")');
      await page.click('.sidebar .nav-item:has-text("Fix the build")');
      await page.fill(MAIN_INPUT, "a note for Main");
      await page.evaluate((conv) => {
        const scroller = document.querySelector(`${conv} .conv-scroller`)!;
        const row = document.querySelector(`${conv} .conv-rows > [data-row-key="main.21"]`)!;
        scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      }, MAIN_CONV);
      const narrow = await mainWidth(page);
      // The line being read: the row at the top of Main's transcript and how far below the scroller's edge it sits. A
      // wider Main re-wraps every row, so `scrollTop` moves even when the line stays; the row is the promise (#334).
      const readingLine = () =>
        page.evaluate((conv) => {
          const scroller = document.querySelector(`${conv} .conv-scroller`)!;
          const top = scroller.getBoundingClientRect().top;
          const row = [...document.querySelectorAll(`${conv} .conv-rows > [data-row-key]`)].find((node) => node.getBoundingClientRect().bottom > top + 1)!;
          // `|| 0` because a rounded `-0` is not `0` to this test's assertion.
          return { key: row.getAttribute("data-row-key"), offset: Math.round(row.getBoundingClientRect().top - top) || 0 };
        }, MAIN_CONV);
      const kept = async () => ({
        draft: await page.inputValue(MAIN_INPUT),
        line: await readingLine(),
        tabs: await tabNames(page),
        open: await selectedTab(page),
      });
      const before = await kept();
      assert.deepEqual(before, { draft: "a note for Main", line: { key: "main.21", offset: 0 }, tabs: ["T-1 · Fix the build", "T-2 · Write the notes"], open: "T-1 · Fix the build" });

      await page.click(".mainbar-wide");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      assert.ok((await mainWidth(page)) > narrow, "Main grows beside the centre");
      assert.deepEqual(await kept(), before, "wide: the same draft, line, tabs and open tab");
      await page.click(".mainbar-wide");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false");
      assert.equal(await mainWidth(page), narrow);
      assert.deepEqual(await kept(), before, "shrunk: the same again");
      assert.ok(await page.isVisible('.conv[data-view="ticket:T1"] >> text=ticket entry 6'), "the open tab shows as it was");
    } finally {
      await context.close();
    }
  });
}

test("settings covers the frame and preserves Main’s wide choice", async () => {
  const { context, page } = await openConsole(browser, server.url, WIDE);
  try {
    await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
    await page.click(".mainbar-wide");
    assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
    await page.keyboard.press("Control+Comma");
    await page.waitForSelector(".settings-page");
    assert.equal(await page.locator("#app").getAttribute("inert"), "", "the frame is inert under the page");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".settings-page", { state: "detached" });
    assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true", "Main is still enlarged");
    assert.ok(await page.isVisible('aside[aria-label="Main"]'));
  } finally {
    await context.close();
  }
});

test("the skip link lands in the body before and after widening Main", async () => {
  for (const wide of [false, true]) {
    const { context, page } = await openConsole(browser, server.url, WIDE);
    try {
      if (wide) await page.click(".mainbar-wide");
      await page.focus(".skip-link");
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => {
        const focused = document.activeElement as HTMLElement | null;
        return focused?.closest(".body") !== null && focused?.checkVisibility() === true && focused.closest("[inert]") === null;
      }), true);
    } finally {
      await context.close();
    }
  }
});

test("a fresh open shows a new tab, Main in its sidebar and Inbox on the left", async () => {
  const { context, page } = await openConsole(browser, server.url, WIDE);
  try {
    assert.equal(new URL(page.url()).hash, "#/main");
    assert.ok(await page.isVisible(".new-tab"));
    assert.deepEqual(await tabNames(page), []);
    assert.ok(await page.isVisible('aside.mainbar .conv[data-view="main"]'));
    assert.equal(await page.getAttribute(".left-inbox", "aria-selected"), "true");
    assert.equal(await page.textContent(".lview h2"), "Inbox");
    await page.click(".left-tickets");
    assert.equal(await page.textContent(".lview h2"), "Tickets");
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    assert.equal(await page.getAttribute(".left-tickets", "aria-selected"), "true");
  } finally {
    await context.close();
  }
});

test("a Ticket opens as a tab, opening it again focuses that tab, and a reload restores the tabs and the open one", async () => {
  const { context, page } = await openConsole(browser, server.url, LAPTOP);
  try {
    await page.click(".left-tickets");
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    await page.click('.sidebar .nav-item:has-text("Write the notes")');
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    assert.deepEqual(await tabNames(page), ["T-1 · Fix the build", "T-2 · Write the notes"]);
    assert.equal(await selectedTab(page), "T-1 · Fix the build");
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    assert.deepEqual(await tabNames(page), ["T-1 · Fix the build", "T-2 · Write the notes"]);
    assert.equal(await selectedTab(page), "T-1 · Fix the build");
    assert.equal(new URL(page.url()).hash, "#/ticket/T1");
  } finally {
    await context.close();
  }
});

test("the tab strip answers the arrow keys and Delete, and each close button is named after its tab", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.click(".left-tickets");
    await page.click('.sidebar .nav-item:has-text("Write the notes")');
    await page.click(".tab-add");
    assert.deepEqual(await tabNames(page), ["T-1 · Fix the build", "T-2 · Write the notes", "새 탭"]);
    assert.deepEqual(await page.locator(".tab-close").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))), ["T-1 · Fix the build 닫기", "T-2 · Write the notes 닫기", "새 탭 닫기"]);
    await page.focus(`${BODY_TAB}:has-text("새 탭")`);
    await page.keyboard.press("ArrowRight");
    assert.equal(await selectedTab(page), "T-1 · Fix the build", "the arrows wrap");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "T-1 · Fix the build");
    await page.keyboard.press("ArrowRight");
    assert.equal(await selectedTab(page), "T-2 · Write the notes");
    await page.keyboard.press("Delete");
    assert.deepEqual(await tabNames(page), ["T-1 · Fix the build", "새 탭"]);
    assert.equal(await selectedTab(page), "새 탭", "closing the open tab opens its neighbour");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "새 탭", "and focus lands on it");
    await page.click('[aria-label="T-1 · Fix the build 닫기"]');
    assert.deepEqual(await tabNames(page), ["새 탭"]);
    assert.equal(await selectedTab(page), "새 탭", "closing another tab keeps the open one");
    await page.click('[aria-label="새 탭 닫기"]');
    assert.deepEqual(await tabNames(page), []);
    assert.equal(new URL(page.url()).hash, "#/main", "with no tab left, Main is what is open");
  } finally {
    await context.close();
  }
});

for (const width of [1440, 1280, 1100]) {
  test(`${width} wide: three columns fill the height above the status bar, and each has its own first row`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 900 });
    try {
      const boxes = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
        return {
          left: box("aside.sidebar"),
          body: box("main.body"),
          right: box("aside.mainbar"),
          status: box("footer.statusbar"),
          rows: [box(".sidebar .rail-top"), box(".tabbar"), box(".mainbar .rail-top")],
          height: innerHeight,
          width: innerWidth,
        };
      });
      // The owner's footer: a 28 px status bar runs the window's bottom under all three columns.
      assert.equal(boxes.status.top, boxes.height - 28);
      assert.equal(boxes.status.bottom, boxes.height);
      assert.equal(boxes.status.left, 0);
      assert.equal(boxes.status.width, boxes.width);
      for (const column of [boxes.left, boxes.body, boxes.right]) {
        assert.equal(column.top, 0);
        assert.equal(column.bottom, boxes.status.top, "a column ends where the status bar begins");
      }
      assert.equal(boxes.body.left, boxes.left.right);
      assert.equal(boxes.body.right, boxes.right.left);
      assert.equal(boxes.right.right, boxes.width);
      for (const row of boxes.rows) {
        assert.equal(row.top, 0);
        assert.equal(row.height, 36);
      }
      // One connection, one Health board and one address: in the bar, and nowhere twice.
      assert.equal(await page.locator("footer.statusbar .conn, footer.statusbar .health, footer.statusbar .tailnet").count(), 3);
      assert.equal(await page.locator(".side-foot .conn, .side-foot .health, .side-foot .tailnet").count(), 0, "the sidebar's foot keeps only the frame's buttons and the instance");
    } finally {
      await context.close();
    }
  });
}

for (const width of [1440, 1280, 1100]) {
  test(`${width} wide: Main is the body's width, and its chat reads at the document's width`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 900 });
    try {
      const boxes = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
        return { body: box("main.body"), main: box("aside.mainbar"), chat: box("aside.mainbar .conv-scroller") };
      });
      // The owner's rule (2026-12-10): the two columns beside the sidebar match, so Main's chat is as wide as the body.
      assert.equal(boxes.main.width, boxes.body.width, `the body is ${boxes.body.width} px wide and Main ${boxes.main.width}`);
      assert.equal(boxes.body.right, boxes.main.left, "nothing lies between them");
      assert.ok(boxes.chat.width >= boxes.main.width - 2, "Main's chat fills its column, its border aside");
    } finally {
      await context.close();
    }
  });
}

test("the frame names its three landmarks and has one brand h1", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, WIDE);
  try {
    assert.equal(await page.locator("h1").count(), 1);
    assert.equal(await page.textContent("h1.brand"), "Pivot");
    assert.deepEqual(await page.locator("aside.sidebar, main, aside.mainbar").evaluateAll((nodes) => nodes.map((node) => `${node.tagName.toLowerCase()}:${node.getAttribute("aria-label")}`)), ["aside:Workspace", "main:본문", "aside:Main"]);
  } finally {
    await context.close();
  }
});

test("Shift+Tab changes the thinking level of the conversation in focus: Main's beside a Ticket tab, the Ticket's in its own composer", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    // Every conversation runs a model with two levels; each change is recorded by the route it goes to.
    const changes: string[] = [];
    const settings = { model: { provider: "test", model: "two-levels" }, thinkingLevel: "off" };
    await page.route("**/api/agents?*", (route) =>
      route.fulfill({ json: { settings, catalogue: { items: [{ provider: "test", model: "two-levels", contextWindow: 1, thinkingLevels: ["off", "low"], cost: { input: 0, output: 0 } }] } } }),
    );
    for (const path of ["models", "agent"]) {
      await page.route(`**/api/${path}`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        changes.push(`${path} ${JSON.parse(route.request().postData() ?? "{}").thinkingLevel}`);
        return route.fulfill({ json: path === "agent" ? { ...settings, thinkingLevel: "low" } : {} });
      });
    }
    await page.reload();
    // "끔" is the "off" level's label.
    await page.waitForSelector('.composer[data-view="ticket:T1"] .thinking-toggle:has-text("끔")');
    await page.waitForSelector('.composer[data-view="main"] .thinking-toggle:has-text("끔")');

    const posted = (path: string) => page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === path);
    await page.focus(MAIN_INPUT);
    let sent = posted("/api/models");
    await page.keyboard.press("Shift+Tab");
    await sent;
    await page.focus('.composer[data-view="ticket:T1"] .composer-input');
    sent = posted("/api/agent");
    await page.keyboard.press("Shift+Tab");
    await sent;
    assert.deepEqual(changes, ["models low", "agent low"], "Main's change goes to Main's settings, the Ticket's to the Ticket's");
  } finally {
    await context.close();
  }
});

for (const width of [721, 768, 800]) {
  test(`${width} wide: the body keeps room to read and write in, and the left sidebar lies over it only while opened`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 800 });
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      assert.equal(await page.getAttribute("#app", "data-shell"), "desktop");
      const widthOf = (selector: string) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().width);
      const room = async () => ({ body: await widthOf("main.body"), input: await widthOf("main.body .composer-input") });
      const first = await room();
      assert.ok(first.body >= 330, `the body is ${first.body} px wide`);
      assert.ok(first.input >= 250, `the Ticket's input is ${first.input} px wide`);
      assert.equal(await page.isVisible(".sidebar"), false, "the Workspace sidebar starts closed");
      assert.ok(await page.isVisible(MAIN_INPUT));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      await page.click('.body .toggle-sidebar');
      assert.ok(await page.isVisible(".sidebar"));
      await page.click(".left-tickets");
      await page.waitForSelector('.sidebar .nav-item:has-text("Write the notes")');
      assert.deepEqual(await room(), first, "the open sidebar lies over the body without narrowing it");
      await page.click('.sidebar .nav-item:has-text("Write the notes")');
      await page.waitForSelector('.conv[data-view="ticket:T3"] >> text=notes entry 4');
      assert.equal(await page.isVisible(".sidebar"), false, "picking a Ticket closes the sidebar");
      await page.click('.body .toggle-sidebar');
      await page.click(".left-inbox");
      assert.equal(await page.getAttribute(".left-inbox", "aria-selected"), "true");
      assert.deepEqual(await room(), first, "the Inbox uses the same overlay");
      await page.click('.sidebar .toggle-sidebar');
      assert.equal(await page.isVisible(".sidebar"), false);
    } finally {
      await context.close();
    }
  });
}


test("shortcut guards protect native editing, composition, consumed keys and the topmost overlay", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, WIDE);
  const input = '.body .composer[data-view="ticket:T1"] .composer-input';
  const tab = '.tab-label[data-view="ticket:T1"]';
  const dispatch = (selector: string, init: Pick<KeyboardEventInit, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode" | "repeat">, consumed = false) => page.locator(selector).evaluate((node, { init, consumed }) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    if (consumed) event.preventDefault();
    node.dispatchEvent(event);
    return event.defaultPrevented;
  }, { init, consumed });
  try {
    await page.locator(input).waitFor();
    for (const init of [{ ctrlKey: true, code: "KeyW" }, { altKey: true, code: "KeyM" }, { key: "Enter", metaKey: true }, { key: "Enter", ctrlKey: true }, { key: "Enter", altKey: true }]) {
      assert.equal(await dispatch(input, init), false, "the textarea keeps modified editing keys");
    }
    assert.equal(await dispatch(tab, { key: "Tab", shiftKey: true }), false, "reverse Tab outside the composer stays native");
    for (const guard of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      assert.equal(await dispatch(tab, { ctrlKey: true, code: "KeyW", ...guard }), false);
    }
    await dispatch(tab, { ctrlKey: true, code: "KeyW" }, true);
    assert.equal(await page.locator(tab).count(), 1, "none of the guarded close keys closed the tab");
    await page.keyboard.press("ControlOrMeta+k");
    await page.locator(".palette-query").waitFor();
    await page.keyboard.press("Control+Shift+Slash");
    assert.equal(await page.isVisible(".shortcuts"), false, "the palette blocks background help");
    assert.equal(await dispatch(".palette-query", { key: "Escape", keyCode: 229 }), false);
    assert.equal(await page.isVisible(".command-palette"), true, "IME owns Escape first");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".command-palette"), false);
    assert.equal(await page.locator(tab).count(), 1);
  } finally {
    await context.close();
  }
});

test("delivered Ctrl+W closes the current centre tab without losing a composer draft; the palette offers the same action", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, WIDE);
  const input = page.locator('.body .composer[data-view="ticket:T1"] .composer-input');
  try {
    await input.waitFor();
    await input.fill("unfinished Ticket draft");
    await input.evaluate((node) => (node as HTMLTextAreaElement).setSelectionRange(2, 6));
    assert.equal(await input.evaluate((node) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, code: "KeyW" });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    }), false, "editable fields retain native Ctrl+W");
    await page.focus('.tab-label[data-view="ticket:T1"]');
    await page.keyboard.press("Control+w");
    await page.waitForFunction(() => document.querySelector('.tab-label[data-view="ticket:T1"]') === null);
    assert.equal(page.isClosed(), false, "the delivered chord closes Pivot's tab, not the page");
    assert.equal(await page.evaluate(() => {
      const field = document.querySelector('.mainbar .composer-input')!;
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, code: "KeyW" });
      field.dispatchEvent(event);
      return event.defaultPrevented;
    }), false, "without a centre tab, the Main field retains its native Control editing chord");
    await page.click(".left-tickets");
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    await input.waitFor();
    assert.deepEqual(await input.evaluate((node) => { const field = node as HTMLTextAreaElement; return [field.value, field.selectionStart, field.selectionEnd]; }), ["unfinished Ticket draft", 2, 6]);
    await page.keyboard.press("ControlOrMeta+k");
    await page.locator(".palette-query").fill("현재 탭 닫기");
    await page.keyboard.press("Control+w");
    assert.equal(await page.locator('.tab-label[data-view="ticket:T1"]').count(), 1, "an open palette owns its keys; no background tab closes");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('.tab-label[data-view="ticket:T1"]') === null);
    assert.equal(await page.isVisible(".command-palette"), false);
  } finally {
    await context.close();
  }
});

test("opening the selected Ticket from the narrow overlay closes it and focuses the Ticket", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width: 800, height: 800 });
  const focused = () =>
    page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      return { inTicket: element?.closest('.composer[data-view="ticket:T1"]') !== null, visible: element?.checkVisibility() === true };
    });
  const openList = async () => {
    await page.click('.body .toggle-sidebar');
    await page.click(".left-tickets");
    await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")');
  };
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    await openList();
    await page.focus('.sidebar .nav-item:has-text("Fix the build")');
    await page.keyboard.press("Enter");
    await page.waitForSelector(".sidebar", { state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.closest('.composer[data-view="ticket:T1"]') !== null);
    assert.deepEqual(await focused(), { inTicket: true, visible: true }, "focus reaches the opened Ticket's composer");
    // The row that is already open closes the list the same way and still leaves focus in sight.
    await openList();
    await page.focus('.sidebar .nav-item:has-text("Fix the build")');
    await page.keyboard.press("Enter");
    await page.waitForSelector(".sidebar", { state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.closest('.composer[data-view="ticket:T1"]') !== null);
    assert.deepEqual(await focused(), { inTicket: true, visible: true }, "the already selected Ticket, picked again");
  } finally {
    await context.close();
  }
});

test("the Inbox does not reopen a Ticket whose last tab was closed", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    await page.click('[aria-label="T-1 · Fix the build 닫기"]');
    await page.waitForFunction(() => location.hash === "#/main");
    assert.deepEqual(await tabNames(page), [], "the only tab is closed");
    await page.click(".left-inbox");
    assert.deepEqual(await tabNames(page), [], "the Inbox does not bring the closed Ticket back");
    assert.ok(await page.isVisible(".new-tab"), "the centre shows a new tab");
    assert.equal(new URL(page.url()).hash, "#/main");
  } finally {
    await context.close();
  }
});

test("a window narrowed and widened again keeps the wide sidebar choice the narrow one never stored", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    assert.ok(await page.isVisible(".sidebar"), "wide, the list sits beside the body");
    await page.setViewportSize({ width: 800, height: 800 });
    await page.waitForSelector(".sidebar", { state: "hidden" });
    await page.click('.body .toggle-sidebar');
    await page.click('.sidebar .toggle-sidebar');
    await page.setViewportSize(LAPTOP);
    await page.waitForSelector(".sidebar", { state: "visible" });
  } finally {
    await context.close();
  }
});

test("the left sidebar fold persists and its gutter resizes and resets its width", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  const gutter = '.gutter[data-gutter="sidebar"]';
  try {
    await page.focus(gutter);
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.getAttribute(gutter, "aria-valuenow"), "272");
    await page.dblclick(gutter);
    assert.equal(await page.getAttribute(gutter, "aria-valuenow"), "248");
    await page.click('.sidebar .toggle-sidebar');
    assert.equal(await page.isVisible(".sidebar"), false);
    assert.equal(await page.getAttribute('.body .toggle-sidebar', "aria-expanded"), "false");
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"]');
    assert.equal(await page.isVisible(".sidebar"), false);
    await page.click('.body .toggle-sidebar');
    assert.equal(await page.getAttribute('.sidebar .toggle-sidebar', "aria-expanded"), "true");
  } finally {
    await context.close();
  }
});

for (const width of [1280, 800]) {
  test(`${width} wide: ] and the palette fold the Inbox sidebar and reveal it from Tickets`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 800 });
    try {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      if (width < 900) await page.keyboard.press("]");
      assert.ok(await page.isVisible(".sidebar"));
      await page.keyboard.press("]");
      assert.equal(await page.isVisible(".sidebar"), false);
      await page.keyboard.press("ControlOrMeta+KeyK");
      await page.fill(".palette-query", "Inbox 목록");
      assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 펴기]"]);
      await page.keyboard.press("Enter");
      assert.ok(await page.isVisible(".sidebar"));
      await page.click(".left-tickets");
      await page.keyboard.press("ControlOrMeta+KeyK");
      await page.fill(".palette-query", "Inbox 열기");
      await page.keyboard.press("Enter");
      assert.equal(await page.getAttribute(".left-inbox", "aria-selected"), "true");
      assert.equal(await selectedTab(page), "T-1 · Fix the build");
      await page.focus('.composer[data-view="ticket:T1"] .composer-input');
      await page.keyboard.press("]");
      assert.equal(await page.inputValue('.composer[data-view="ticket:T1"] .composer-input'), "]");
      assert.ok(await page.isVisible(".sidebar"));
    } finally {
      await context.close();
    }
  });
}
test("the palette keeps keyboard focus inside itself, makes the page inert and gives focus back", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  const insideSheet = () => page.evaluate(() => document.activeElement?.closest(".palette-sheet") !== null);
  const input = '.composer[data-view="ticket:T1"] .composer-input';
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    await page.focus(input);
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.waitForSelector(".command-palette", { state: "visible" });
    assert.notEqual(await page.getAttribute("#app", "inert"), null, "the page behind the palette is inert");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("palette-query")), true);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await insideSheet(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("palette-row")), true);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("palette-query")), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".command-palette"), false);
    assert.equal(await page.getAttribute("#app", "inert"), null, "the page is usable again");
    assert.equal(await page.evaluate((selector) => document.activeElement === document.querySelector(selector), input), true, "focus goes back to what opened it");
  } finally {
    await context.close();
  }
});


test("the palette's row opens the new-Workspace dialog: name, five layouts, a preview, a disabled 만들기, and focus that stays in", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, LAPTOP);
  const dialog = ".workspace-dialog";
  const preview = '.workspace-dialog .ws-lab:has-text("미리보기")';
  try {
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "새 Workspace");
    await page.keyboard.press("Enter");
    await page.waitForSelector(dialog, { state: "visible" });
    assert.notEqual(await page.getAttribute("#app", "inert"), null, "the page behind the dialog is inert");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("ws-in")), true, "the name field has focus");
    assert.equal(await page.locator(".ws-pre").count(), 5, "five compositions");
    assert.equal(await page.isDisabled('.workspace-dialog button:has-text("만들기")'), true, "making one is not implemented");
    const cancel = await page.locator('.workspace-dialog button:has-text("취소")').boundingBox();
    assert.ok(cancel !== null && cancel.height >= 24, "Cancel keeps the 24 px desktop target");
    const row = await page.locator(".ws-pre").evaluateAll((nodes) => nodes.slice(0, 2).map((node) => node.getBoundingClientRect().toJSON()));
    assert.equal(row[0]?.top, row[1]?.top, "two layout columns at 1280");
    assert.equal(await page.textContent(preview), "미리보기 · Inbox + Ticket");
    await page.click('.ws-pre:has-text("2열")');
    assert.equal(await page.textContent(preview), "미리보기 · 2열", "choosing a layout updates the preview");
    await page.focus(".ws-in");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.closest(".workspace-dialog") !== null), true, "Shift+Tab wraps inside the dialog");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("ws-in")), true, "Tab from the last control wraps to the field");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(dialog), false);
    assert.equal(await page.getAttribute("#app", "inert"), null, "the page is usable again");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("composer-input")), true, "focus goes to the visible composer");
  } finally {
    await context.close();
  }
});

test("the palette's 새 Workspace row is the only entry, and the sidebar carries no hint, no + and no compose entry", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, LAPTOP);
  try {
    assert.equal(await page.locator(".sidebar .ws-hint").count(), 0, "the owner's direction: the sidebar carries no hint");
    assert.equal(await page.locator(".sidebar .ws-add-hint").count(), 0, "the owner's direction: the sidebar does not offer composing a Workspace");
    assert.equal(await page.locator(".sidebar .ws-add").count(), 0, "the owner's direction: no + in the Workspace sidebar");
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "새 Workspace");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["새 Workspace…"]);
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible(".workspace-dialog"), true, "the palette's row opens the dialog");
    assert.equal(await page.isVisible(".command-palette"), false, "and closes the palette");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".workspace-dialog"), false);
  } finally {
    await context.close();
  }
});
test("hiding Main from the palette leaves focus on the visible Main toggle", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, WIDE);
  try {
    await page.waitForSelector(MAIN_INPUT);
    await page.focus(MAIN_INPUT);
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.waitForSelector(".command-palette", { state: "visible" });
    await page.fill(".palette-query", "Main 숨");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".command-palette", { state: "hidden" });
    assert.equal(await page.isVisible(".mainbar"), false, "the Main column is hidden");
    assert.equal(await page.evaluate(() => document.activeElement?.closest(".toggle-main") !== null), true, "focus is on the visible Main toggle, not the hidden composer");
  } finally {
    await context.close();
  }
});

test("the list shortcut leaves the background unchanged while a modal owns focus", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, WIDE);
  try {
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "새 Workspace");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".workspace-dialog", { state: "visible" });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BUTTON", "focus sits on a dialog button");
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".sidebar"), "the dialog's key does not fold the sidebar behind it");
    assert.equal(await page.isVisible(".workspace-dialog"), true);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".workspace-dialog", { state: "hidden" });
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.waitForSelector(".command-palette", { state: "visible" });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BUTTON", "focus sits on a palette row");
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".sidebar"), "the palette's key does not fold the sidebar either");
  } finally {
    await context.close();
  }
});

test("the sidebar footer's screenshots at 1440 light and dark and 1280 light", async () => {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (dir === undefined) return;
  await mkdir(dir, { recursive: true });
  for (const [name, viewport, media] of [
    ["footer-light-1440", WIDE, { colorScheme: "light" as const }],
    ["footer-dark-1440", WIDE, { colorScheme: "dark" as const }],
    ["footer-light-1280", LAPTOP, { colorScheme: "light" as const }],
  ] as const) {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport, media);
    try {
      await page.waitForSelector("aside[aria-label='Workspace'] .wsrow");
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.evaluate(() => {
        const drawn = Promise.withResolvers<undefined>();
        requestAnimationFrame(() => requestAnimationFrame(() => drawn.resolve(undefined)));
        return drawn.promise;
      });
      await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
    } finally {
      await context.close();
    }
  }
});
