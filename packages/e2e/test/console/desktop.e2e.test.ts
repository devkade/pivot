// The desktop shell (#159): the Workspace sidebar runs the full height and carries brand, search and footer; the body
// has one bar above it with its tabs; Main docks beside it. Checked at 1440 and 1280 wide in Chrome.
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
    entries: { main: turns("main", 30), T1: turns("ticket", 6), T3: turns("notes", 4) },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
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

for (const viewport of [WIDE, LAPTOP]) {
  test(`${viewport.width} wide: Main stays in sight beside an open Ticket tab, and nothing opens a second copy of it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      assert.ok(await page.isVisible('aside[aria-label="Main"]'));
      assert.deepEqual(await tabNames(page), ["Fix the build"]);
      // The sidebar's Main workspace opens Main enlarged over the body: no tab, and still one transcript of it.
      await page.click('.sidebar .ws-item:has-text("Main")');
      assert.equal(new URL(page.url()).hash, "#/main");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      assert.deepEqual(await tabNames(page), ["Fix the build"], "the tab stays under it");
      assert.equal(await page.locator(`${BODY_TAB}[aria-selected="true"]`).count(), 0);
      assert.equal(await page.getAttribute(".body-row", "inert"), "", "the body is inert under Main");
      // The Inbox workspace puts Main back in its column and returns to the Ticket it had open.
      await page.click('.sidebar .ws-item:has-text("Inbox")');
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false");
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      assert.equal(await selectedTab(page), "Fix the build", "the Ticket it had open is selected again");
      // All shows the Tickets, never Main's entries, and has no composer of its own to reach Main through.
      await page.click('.sidebar .nav-item:has-text("전체")');
      await page.waitForSelector('.conv[data-view="all"] >> text=notes entry 4');
      assert.equal(await page.locator('.conv[data-view="all"] >> text=main entry').count(), 0);
      assert.equal(await page.isVisible('.composer[data-view="all"]'), false);
      assert.equal(await page.locator(MAIN_CONV).count(), 1, "one copy of Main's conversation, in its sidebar");
      assert.equal(await page.locator('.composer[data-view="main"]').count(), 1);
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
      await page.keyboard.press("Alt+KeyM");
      assert.equal(await page.isVisible('aside[aria-label="Main"]'), false, "Alt+M hides Main");
      assert.equal(await page.getAttribute(".toggle-main", "aria-pressed"), "false");
      await page.click(".toggle-main");
      assert.ok(await page.isVisible('aside[aria-label="Main"]'), "the title bar's toggle shows it again");
      assert.equal(await page.inputValue(MAIN_INPUT), "a note for Main");
      assert.equal(await mainReadingRow(page), "main.21");
      // Main's own header carries no second hide control: the title bar's toggle is the one button for the state, so the
      // only way to hide from inside Main is the shortcut, and the same button brings it back.
      assert.equal(await page.locator(".mainbar-hide").count(), 0, "Main's header has no second hide button");
      await page.keyboard.press("Alt+KeyM");
      assert.equal(await page.isVisible('aside[aria-label="Main"]'), false, "Alt+M hides Main again");
      await page.click(".toggle-main");
      assert.ok(await page.isVisible('aside[aria-label="Main"]'));
      assert.equal(await page.inputValue(MAIN_INPUT), "a note for Main");
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: there is no bottom panel; settings is a full page and the job list is a body tab`, async () => {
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
      assert.equal(await page.textContent(BODY_TAB_SELECTED), "Fix the build", "the same tab");

      // The job list opens as a body tab; closing it returns to the tab it covered, not the neighbour a close picks.
      await page.click('.sidebar .nav-item:has-text("Write the notes")');
      await page.click('.sidebar .nav-item:has-text("Fix the build")');
      await page.click(".toggle-jobs");
      assert.deepEqual(await tabNames(page), ["Fix the build", "Write the notes", "작업"]);
      assert.equal(await selectedTab(page), "작업");
      assert.ok(await page.isVisible(".jobs-pane"));
      await page.click('[aria-label="작업 닫기"]');
      assert.deepEqual(await tabNames(page), ["Fix the build", "Write the notes"]);
      assert.equal(await selectedTab(page), "Fix the build", "the tab Jobs covered, not its neighbour Write the notes");
    } finally {
      await context.close();
    }
  });
}

// ---- Main enlarged over the body (#161) ----------------------------------------------------------------------------

const mainWidth = (page: Page) => page.locator("aside.mainbar").evaluate((node) => node.getBoundingClientRect().width);

/** The frame's boxes as drawn: the body's bar, the status bar and an enlarged Main between them. */
const frameBoxes = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
    return { bodyBar: box(".body-bar"), main: box("aside.mainbar"), status: box("footer.statusbar"), sidebar: box("aside.sidebar"), width: innerWidth };
  });

/** What the window's top-right corner is drawn by: the body's bar, Main's own header, or nothing of either. */
const topRightCorner = (page: Page) =>
  page.evaluate(() => {
    const node = document.elementFromPoint(innerWidth - 2, 2);
    if (node?.closest(".body-bar") != null) return "bar";
    if (node?.closest("aside.mainbar") != null) return "main";
    return `neither: ${node?.tagName.toLowerCase() ?? "nothing"}`;
  });

for (const width of [1440, 1280, 1100]) {
  test(`${width} wide: enlarged Main fills the body, from under its bar down to the status bar`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 900 });
    try {
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      assert.deepEqual(
        { bodyBar: await page.locator(".body-bar").count(), status: await page.locator("footer.statusbar").count() },
        { bodyBar: 1, status: 1 },
        "the frame draws the body's bar above Main and the status bar below it",
      );
      const docked = await frameBoxes(page);
      // Docked, the bar's right edge is Main's column's left edge, and Main's own header is over the window's top-right.
      assert.equal(Math.round(docked.bodyBar.right), Math.round(docked.main.left), `the bar above the body ends where Main's column begins: ${JSON.stringify(docked)}`);
      assert.equal(await topRightCorner(page), "main", "docked: Main's header draws the window's top-right corner");
      await page.click(".mainbar-wide");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      const enlarged = await frameBoxes(page);
      // #413: the bar keeps the body column's width, so an enlarged Main left a 44 px strip of the frame's bare
      // background along the window's top-right. The bar runs on to Main's edge, which is the window's right edge now.
      assert.deepEqual(
        { barRight: Math.round(enlarged.bodyBar.right), mainRight: Math.round(enlarged.main.right) },
        { barRight: enlarged.width, mainRight: enlarged.width },
        `the bar above an enlarged Main reaches the window's right edge: ${JSON.stringify(enlarged)}`,
      );
      assert.equal(Math.round(enlarged.bodyBar.bottom), Math.round(enlarged.main.top), "and Main starts on its underside");
      assert.equal(await topRightCorner(page), "bar", "enlarged: the bar draws the window's top-right corner, not bare frame");
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        0,
        "the bar's extra width adds no sideways overflow",
      );
      // #404 lost the frame's rows, so Main fell into an implicit second row: it covered the window's bottom half and
      // cut the sidebar in half. It belongs in the body's own row, its top under the body's bar and its bottom on the bar.
      assert.deepEqual(
        { top: Math.round(enlarged.main.top), bottom: Math.round(enlarged.main.bottom), left: Math.round(enlarged.main.left), right: Math.round(enlarged.main.right) },
        { top: Math.round(enlarged.bodyBar.bottom), bottom: Math.round(enlarged.status.top), left: Math.round(enlarged.bodyBar.left), right: enlarged.width },
        `an enlarged Main fills the body's cells: ${JSON.stringify(enlarged)}`,
      );
      assert.equal(Math.round(enlarged.sidebar.height), Math.round(docked.sidebar.height), "enlarging moves nothing else");
      // At 1100 the sidebar is a drawer over the body, so it has no column of its own to end at.
      if (width >= 1280) assert.equal(Math.round(enlarged.sidebar.bottom), Math.round(enlarged.status.top), `the sidebar ends at the bar: ${JSON.stringify(enlarged.sidebar)}`);
      assert.equal(Math.round(enlarged.status.height), 28, "and the status bar stays at the window's bottom");
      // Back in its column, exactly where it was.
      await page.click(".mainbar-wide");
      const shrunk = await frameBoxes(page);
      assert.deepEqual(
        { top: Math.round(shrunk.main.top), bottom: Math.round(shrunk.main.bottom), left: Math.round(shrunk.main.left), right: Math.round(shrunk.main.right) },
        { top: Math.round(docked.main.top), bottom: Math.round(docked.main.bottom), left: Math.round(docked.main.left), right: Math.round(docked.main.right) },
        "shrinking puts Main back in its column",
      );
      assert.equal(Math.round(shrunk.bodyBar.right), Math.round(docked.bodyBar.right), "and the bar back to its own width");
      assert.equal(await topRightCorner(page), "main", "Main's header draws the corner again");
    } finally {
      await context.close();
    }
  });
}
for (const viewport of [WIDE, LAPTOP]) {
  test(`${viewport.width} wide: enlarging and shrinking Main keeps its draft, its reading position and the tabs under it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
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
      assert.deepEqual(before, { draft: "a note for Main", line: { key: "main.21", offset: 0 }, tabs: ["Fix the build", "Write the notes"], open: "Fix the build" });

      await page.click(".mainbar-wide");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      assert.ok((await mainWidth(page)) > narrow * 2, "Main covers the body");
      assert.equal(await page.getAttribute(".body-row", "inert"), "", "the body is under it, inert");
      assert.deepEqual(await kept(), before, "enlarged: the same draft, line, tabs and open tab");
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

test("settings covers an enlarged Main and gives it back exactly as it was", async () => {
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

test("the skip link lands in the body on a fresh open and in Main once it is enlarged", async () => {
  // Focus is in sight and reachable: not under a hidden or inert region.
  const landed = (page: Page) =>
    page.evaluate(() => {
      const focused = document.activeElement as HTMLElement | null;
      return { main: focused?.closest(".mainbar") !== null, body: focused?.closest("main.body") !== null, usable: focused?.checkVisibility() === true && focused.closest("[inert]") === null };
    });
  for (const [address, enlarge, region] of [
    ["", async () => undefined, "body"],
    ["#/ticket/T1", (page: Page) => page.click(".mainbar-wide"), "main"],
  ] as const) {
    const { context, page } = await openConsole(browser, `${server.url}${address}`, WIDE);
    try {
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      await enlarge(page);
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), region === "main" ? "true" : "false");
      await page.focus(".skip-link");
      await page.keyboard.press("Enter");
      const focus = await landed(page);
      assert.deepEqual({ main: focus.main, body: focus.body, usable: focus.usable }, { main: region === "main", body: region === "body", usable: true }, `opened at "${address}"`);
    } finally {
      await context.close();
    }
  }
});

test("a fresh open with no view in the address is the Inbox: Main docked and the Ticket list shown", async () => {
  const { context, page } = await openConsole(browser, server.url, WIDE);
  try {
    await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
    assert.equal(new URL(page.url()).hash, "#/main");
    assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false");
    assert.ok(await page.isVisible("main.body"), "the body is the screen");
    assert.ok(await page.isVisible(".inbox"), "the Ticket list is the first screen, not folded");
    assert.equal(await page.getAttribute('.sidebar .ws-item:has-text("Inbox")', "aria-current"), "page");
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false");
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    // A reload names the Ticket in the address, so it opens the Ticket beside a narrow Main.
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false");
  } finally {
    await context.close();
  }
});

test("a Ticket opens as a tab, opening it again focuses that tab, and a reload restores the tabs and the open one", async () => {
  const { context, page } = await openConsole(browser, server.url, LAPTOP);
  try {
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    await page.click('.sidebar .nav-item:has-text("Write the notes")');
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    assert.deepEqual(await tabNames(page), ["Fix the build", "Write the notes"]);
    assert.equal(await selectedTab(page), "Fix the build");
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    assert.deepEqual(await tabNames(page), ["Fix the build", "Write the notes"]);
    assert.equal(await selectedTab(page), "Fix the build");
    assert.equal(new URL(page.url()).hash, "#/ticket/T1");
  } finally {
    await context.close();
  }
});

test("the tab strip answers the arrow keys and Delete, and each close button is named after its tab", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.click('.sidebar .nav-item:has-text("Write the notes")');
    await page.click('.sidebar .nav-item:has-text("전체")');
    assert.deepEqual(await tabNames(page), ["Fix the build", "Write the notes", "전체"]);
    assert.deepEqual(await page.locator(".tab-close").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))), ["Fix the build 닫기", "Write the notes 닫기", "전체 닫기"]);
    await page.focus(`${BODY_TAB}:has-text("전체")`);
    await page.keyboard.press("ArrowRight");
    assert.equal(await selectedTab(page), "Fix the build", "the arrows wrap");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Fix the build");
    await page.keyboard.press("ArrowRight");
    assert.equal(await selectedTab(page), "Write the notes");
    await page.keyboard.press("Delete");
    assert.deepEqual(await tabNames(page), ["Fix the build", "전체"]);
    assert.equal(await selectedTab(page), "전체", "closing the open tab opens its neighbour");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "전체", "and focus lands on it");
    await page.click('[aria-label="Fix the build 닫기"]');
    assert.deepEqual(await tabNames(page), ["전체"]);
    assert.equal(await selectedTab(page), "전체", "closing another tab keeps the open one");
    await page.click('[aria-label="전체 닫기"]');
    assert.deepEqual(await tabNames(page), []);
    assert.equal(new URL(page.url()).hash, "#/main", "with no tab left, Main is what is open");
  } finally {
    await context.close();
  }
});

for (const width of [1440, 1280, 1100]) {
  test(`${width} wide: the Workspace sidebar runs from the top down to the status bar, and the body bar runs only from it to Main`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 900 });
    try {
      await page.waitForSelector("aside.sidebar", { state: "attached" });
      if (!(await page.isVisible("aside.sidebar"))) await page.click(".toggle-sidebar");
      assert.equal(await page.locator("footer.statusbar").count(), 1, "the frame draws its status bar");
      const boxes = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
        return { sidebar: box("aside.sidebar"), bodyBar: box(".body-bar"), main: box("aside.mainbar"), status: box("footer.statusbar"), height: innerHeight, width: innerWidth };
      });
      // The owner's footer (2026-12-08, kept after #404): one status bar runs the window's whole width along its bottom,
      // and every column above it ends where it starts.
      assert.equal(await page.locator("header.titlebar").count(), 0, "no bar spans the window above the frame");
      assert.deepEqual({ left: Math.round(boxes.status.left), right: Math.round(boxes.status.right), bottom: Math.round(boxes.status.bottom), height: Math.round(boxes.status.height) }, { left: 0, right: boxes.width, bottom: boxes.height, height: 28 }, `the status bar runs the bottom edge: ${JSON.stringify(boxes.status)}`);
      assert.ok(Math.abs(boxes.sidebar.top) <= 1 && Math.abs(boxes.sidebar.bottom - boxes.status.top) <= 1, `the sidebar runs down to the bar: ${JSON.stringify(boxes.sidebar)}`);
      if (width >= 1280) {
        assert.ok(Math.abs(boxes.bodyBar.left - boxes.sidebar.right) <= 1, "the body bar starts at the sidebar's right edge");
        assert.ok(boxes.bodyBar.right <= boxes.main.left + 1, "and ends at Main's left edge");
        assert.ok(Math.abs(boxes.main.top) <= 1 && Math.abs(boxes.main.bottom - boxes.status.top) <= 1, "Main ends at the bar too");
      }
      // One of each: the frame's connection, Health board and address sit in the status bar, not a second time in the
      // sidebar footer that #404 put them in.
      assert.equal(await page.locator(".side-foot .conn, .side-foot .health, .side-foot .tailnet").count(), 0, "the sidebar footer keeps its buttons, not a second copy");
      assert.deepEqual(
        { conn: await page.locator("footer.statusbar .conn").count(), health: await page.locator("footer.statusbar .health").count(), tailnet: await page.locator("footer.statusbar .tailnet").count() },
        { conn: 1, health: 1, tailnet: 1 },
        "the bar carries one of each",
      );
    } finally {
      await context.close();
    }
  });
}

test("the frame names its landmarks and has one h1", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, WIDE);
  try {
    assert.equal(await page.locator("h1").count(), 1);
    const landmarks = await page.evaluate(() =>
      [...document.querySelectorAll("aside.sidebar, main, aside.inbox, aside.mainbar")].map((node) => `${node.tagName.toLowerCase()}:${node.getAttribute("aria-label")}`),
    );
    assert.deepEqual(landmarks, ["aside:Workspace", "main:본문", "aside:Inbox", "aside:Main"]);
    assert.equal(await page.locator("header.titlebar").count(), 0, "the full-width title bar is gone");
    assert.equal(await page.locator("footer.statusbar").count(), 1, "the full-width status bar stays, as the owner asked after #404");
    assert.equal(await page.locator(".activitybar").count(), 0, "the activity bar is gone");
    // The Workspace sidebar stays on the left of Main; there is no swap control in the footer.
    const leftOf = (selector: string) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().left);
    assert.ok((await leftOf("aside.sidebar")) < (await leftOf("aside.mainbar")));
    assert.equal(await page.locator(".toggle-side").count(), 0, "the sidebar footer offers no swap");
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
  test(`${width} wide: the body keeps room to read and write in, and the sidebar and Inbox pane lie over it only while opened`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 800 });
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      assert.equal(await page.getAttribute("#app", "data-shell"), "desktop");
      const widthOf = (selector: string) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().width);
      const room = async () => ({ body: await widthOf("main.body"), input: await widthOf("main.body .composer-input") });
      const first = await room();
      assert.ok(first.body >= 400, `the body is ${first.body} px wide`);
      assert.ok(first.input >= 320, `the Ticket's input is ${first.input} px wide`);
      assert.ok(await page.isVisible(MAIN_INPUT), "Main stays beside it");
      assert.equal(await page.isVisible(".sidebar"), false, "the Workspace sidebar starts closed");
      assert.equal(await page.isVisible(".inbox"), false, "the Inbox pane starts closed, not narrowing the body");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing scrolls sideways");

      await page.click(".toggle-sidebar");
      assert.ok(await page.isVisible(".sidebar"));
      await page.waitForSelector('.sidebar .nav-item:has-text("Write the notes")');
      assert.deepEqual(await room(), first, "the open sidebar lies over the body without narrowing it");
      await page.click('.sidebar .nav-item:has-text("Write the notes")');
      await page.waitForSelector('.conv[data-view="ticket:T3"] >> text=notes entry 4');
      assert.equal(await page.isVisible(".sidebar"), false, "picking a Ticket closes the sidebar");
      await page.click(".toggle-sidebar");
      await page.click('.sidebar .ws-item:has-text("Inbox")');
      assert.ok(await page.isVisible(".inbox"), "the Inbox pane lies over the body");
      assert.deepEqual(await room(), first, "and does not narrow it");
      await page.click(".inbox-fold");
      assert.equal(await page.isVisible(".inbox"), false);
    } finally {
      await context.close();
    }
  });
}

for (const width of [1280, 800]) {
  test(`${width} wide: a search from an enlarged Main brings the Ticket list into sight`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 800 });
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      // Enlarge Main the way each width offers: the Main workspace on a wide window, its own button on a narrow one.
      // On a narrow window the search lives in the sidebar, so the overlay is opened first.
      if (width >= 1230) await page.click('.sidebar .ws-item:has-text("Main")');
      else {
        await page.click(".mainbar-wide");
        await page.click(".toggle-sidebar");
      }
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      await page.fill(".title-search", "Write the notes");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false", "the search shrinks Main so the list can show");
      await page.waitForSelector('.sidebar .nav-item:has-text("Write the notes")');
      assert.ok(await page.isVisible('.sidebar .nav-item:has-text("Write the notes")'), "the matching Ticket is in sight");
      assert.ok(await page.isVisible("main.body"), "and the body is not left under Main");
    } finally {
      await context.close();
    }
  });
}

test("a narrow window returns keyboard focus to the opened Ticket when the sidebar overlay closes", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width: 800, height: 800 });
  const focused = () =>
    page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      return { inTicket: element?.closest('.composer[data-view="ticket:T1"]') !== null, visible: element?.checkVisibility() === true };
    });
  const openList = async () => {
    await page.click(".toggle-sidebar");
    await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")');
  };
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    await openList();
    await page.focus('.sidebar .nav-item:has-text("Fix the build")');
    await page.keyboard.press("Enter");
    await page.waitForSelector(".sidebar", { state: "hidden" });
    assert.deepEqual(await focused(), { inTicket: true, visible: true }, "the opened Ticket's composer has focus, not a hidden row");
    // The row that is already open closes the list the same way and still leaves focus in sight.
    await openList();
    await page.focus('.sidebar .nav-item:has-text("Fix the build")');
    await page.keyboard.press("Enter");
    await page.waitForSelector(".sidebar", { state: "hidden" });
    assert.deepEqual(await focused(), { inTicket: true, visible: true }, "the already selected Ticket, picked again");
  } finally {
    await context.close();
  }
});

test("the Inbox does not reopen a Ticket whose last tab was closed", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    await page.click('[aria-label="Fix the build 닫기"]');
    await page.waitForFunction(() => location.hash === "#/main");
    assert.deepEqual(await tabNames(page), [], "the only tab is closed");
    await page.click('.sidebar .ws-item:has-text("Inbox")');
    assert.deepEqual(await tabNames(page), [], "the Inbox does not bring the closed Ticket back");
    assert.ok(await page.isVisible(".body-empty"), "it shows its empty state instead");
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
    await page.click(".toggle-sidebar");
    await page.click(".side-close");
    await page.setViewportSize(LAPTOP);
    await page.waitForSelector(".sidebar", { state: "visible" });
  } finally {
    await context.close();
  }
});

// ---- the Inbox list folds to its rail (v24p F4) ---------------------------------------------------------------------

const railDots = ".inbox-rail span[title]";

test("the Inbox folds from its header and the rail unfolds it; the fold is kept for the next visit", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")');
    await page.click(".inbox-fold");
    assert.equal(await page.isVisible(".inbox"), false, "the list is folded away");
    assert.ok(await page.isVisible(".inbox-rail"), "the rail takes its place, 40 px wide");
    assert.equal(await page.locator(".inbox-rail").evaluate((node) => node.getBoundingClientRect().width), 40);
    assert.equal(await page.getAttribute(".inbox-rail", "aria-label"), "Inbox 목록 펴기", "nothing waits on a person in this fixture");
    assert.equal(await page.locator(railDots).count(), 0, "no decisions in this fixture, so no dots");
    await page.click(".inbox-rail");
    assert.ok(await page.isVisible(".inbox"), "the rail brings the list back");
    assert.equal(await page.isVisible(".inbox-rail"), false);
    // A fold is a frame choice, kept like the sidebar's.
    await page.click(".inbox-fold");
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    assert.ok(await page.isVisible(".inbox-rail"), "the next visit opens folded");
    assert.equal(await page.isVisible(".inbox"), false);
  } finally {
    await context.close();
  }
});

test("] folds and unfolds the Inbox unless a field has the key, and a double-click on the handle restores its width", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")');
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".inbox-rail"), "] folds the list");
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".inbox"), "] unfolds it again");
    // The composer keeps its own ].
    await page.focus('.composer[data-view="ticket:T1"] .composer-input');
    await page.keyboard.press("]");
    assert.equal(await page.inputValue('.composer[data-view="ticket:T1"] .composer-input'), "]");
    assert.ok(await page.isVisible(".inbox"), "typing ] does not fold the list");
    // A double-click on the list|Ticket boundary puts its width back to the default and never folds the list.
    await page.dblclick(".gutter");
    assert.ok(await page.isVisible(".inbox"), "the double-click leaves the list open");
    assert.equal(await page.getAttribute(".gutter", "aria-valuenow"), "288", "and the default width is back");
  } finally {
    await context.close();
  }
});

test("the rail counts the rows that wait on a person, and draws one dot per row", async () => {
  const rail = await startConsole({
    tickets: [
      { ticketId: "W1", title: "Working", status: "working", updatedAt: Date.now() },
      { ticketId: "B1", title: "Blocked", status: "blocked", updatedAt: Date.now() - 1000, questions: [{ id: "q1", text: "which?", blocking: true, askedAt: Date.now() - 2000 }] },
      { ticketId: "A1", title: "Attention", status: "attention", updatedAt: Date.now() - 500, questions: [{ id: "q2", text: "how?", blocking: false, askedAt: Date.now() - 1000 }] },
      { ticketId: "C1", title: "Done", status: "completed", updatedAt: Date.now() - 90_000 },
    ],
    entries: { main: [{ id: "m1", at: Date.now(), kind: "user", text: "main entry 1" }] },
  });
  const { context, page } = await openConsole(browser, `${rail.url}#/main`, LAPTOP);
  try {
    await page.waitForSelector('.sidebar .nav-item:has-text("Blocked")');
    await page.click(".inbox-fold");
    assert.equal(await page.getAttribute(".inbox-rail", "aria-label"), "Inbox 목록 펴기 · 기다리는 항목 2건", "the blocking and the open question both wait");
    assert.equal(await page.textContent(".inbox-rail .bg-warn"), "2");
    assert.deepEqual(await page.locator(railDots).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title"))), ["which?", "how?"], "one dot per waiting row");
    assert.deepEqual(await page.locator(railDots).evaluateAll((nodes) => nodes.map((node) => [...node.classList].find((name) => name.startsWith("bg-")))), ["bg-error", "bg-warn"], "each dot takes its Ticket's tone");
    assert.equal(await page.locator(railDots).count(), 2, "the working and finished Tickets have no dot");
  } finally {
    await context.close();
    await rail.close();
  }
});

test("on a narrow window ] opens and closes the Inbox pane over the body", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 800, height: 800 });
  try {
    assert.equal(await page.isVisible(".inbox"), false, "the list starts closed");
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".inbox"), "] opens it over the body");
    assert.equal(await page.isVisible(".inbox-rail"), false, "a narrow window has the overlay, not the rail");
    await page.keyboard.press("]");
    assert.equal(await page.isVisible(".inbox"), false, "] closes it");
  } finally {
    await context.close();
  }
});

test("Cmd/Ctrl+K opens the command palette, and its Inbox row folds and unfolds the list", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")');
    await page.keyboard.press("Control+KeyK");
    await page.waitForSelector(".command-palette", { state: "visible" });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("palette-query")), true, "the palette's field has focus");
    assert.equal(await page.locator(".palette-row").count(), 7, "the frame's actions");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 접기]"]);
    await page.keyboard.press("Enter");
    assert.ok(await page.isVisible(".inbox-rail"), "the row folded the list");
    assert.equal(await page.isVisible(".command-palette"), false, "and closed the palette");
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 펴기]"]);
    await page.keyboard.press("Enter");
    assert.ok(await page.isVisible(".inbox"), "the same row unfolds it");
    await page.keyboard.press("Control+KeyK");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".command-palette"), false, "Escape closes it");
  } finally {
    await context.close();
  }
});

test("on a narrow window the Inbox header and ] move the same overlay", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 800, height: 800 });
  try {
    assert.equal(await page.isVisible(".inbox"), false, "the overlay starts closed");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".inbox"), "] opens it");
    await page.click(".inbox-fold");
    assert.equal(await page.isVisible(".inbox"), false, "the header closes it");
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".inbox"), "] opens it again after the header");
    await page.click(".inbox-fold");
    assert.equal(await page.isVisible(".inbox"), false, "and the header closes it again");
    // The same after the Workspace sidebar opened the pane.
    await page.click(".toggle-sidebar");
    await page.click('.sidebar .ws-item:has-text("Inbox")');
    assert.ok(await page.isVisible(".inbox"));
    await page.click(".inbox-fold");
    assert.equal(await page.isVisible(".inbox"), false, "one state for both entry points");
  } finally {
    await context.close();
  }
});

for (const width of [1280, 800]) {
  test(`${width} wide: the palette's Inbox command does the whole workspace transition`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 800 });
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      if (width >= 1230) await page.click('.sidebar .ws-item:has-text("Main")');
      else await page.click(".mainbar-wide");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      await page.keyboard.press("Control+KeyK");
      await page.fill(".palette-query", "Inbox 열기");
      await page.keyboard.press("Enter");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false", "Main is back in its column");
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      assert.equal(await selectedTab(page), "Fix the build", "the Inbox's Ticket is selected again");
      if (width >= 1230) assert.ok(await page.isVisible(".inbox"), "and the list is shown");
      else assert.ok(await page.isVisible(".inbox"), "and the narrow overlay is open");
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
    await page.keyboard.press("Control+KeyK");
    await page.waitForSelector(".command-palette", { state: "visible" });
    assert.notEqual(await page.getAttribute("#app", "inert"), null, "the page behind the palette is inert");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("palette-query")), true);
    await page.keyboard.press("Shift+Tab");
    console.log("AFTER SHIFTTAB:", await page.evaluate(() => document.activeElement?.outerHTML.slice(0,120)));
    assert.equal(await insideSheet(), true, "Shift+Tab from the first control wraps to the last, inside the dialog");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("palette-row")), true);
    await page.keyboard.press("Tab");
    console.log("AFTER TAB:", await page.evaluate(() => document.activeElement?.outerHTML.slice(0,120)));
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("palette-query")), true, "Tab from the last wraps to the field");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".command-palette"), false);
    assert.equal(await page.getAttribute("#app", "inert"), null, "the page is usable again");
    assert.equal(await page.evaluate((selector) => document.activeElement === document.querySelector(selector), input), true, "focus goes back to what opened it");
  } finally {
    await context.close();
  }
});

test("at a narrow width the palette's list row moves the same overlay as the header and ]", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 800, height: 800 });
  try {
    assert.equal(await page.isVisible(".inbox"), false, "the overlay starts closed");
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 펴기]"]);
    await page.keyboard.press("Enter");
    assert.ok(await page.isVisible(".inbox"), "the row opened the overlay");
    assert.equal(await page.isVisible(".command-palette"), false);
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 접기]"], "the label follows the overlay");
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible(".inbox"), false, "and the row closed it");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".inbox"), "] opens it");
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 접기]"]);
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible(".inbox"), false, "the palette closes the overlay the key opened");
  } finally {
    await context.close();
  }
});

test("unfolding the Inbox from the palette brings it into sight over enlarged Main, wide and narrow", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, LAPTOP);
  const wide = () => page.getAttribute("[data-main-wide]", "data-main-wide");
  try {
    await page.click(".inbox-fold");
    assert.equal(await page.isVisible(".inbox"), false, "the list is folded");
    await page.click(".mainbar-wide");
    assert.equal(await wide(), "true", "Main covers the body");
    assert.equal(await page.isVisible(".inbox"), false, "and the folded list with it");
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 펴기]"], "the row says it will show the list");
    await page.keyboard.press("Enter");
    assert.equal(await wide(), "false", "the row brought Main back to its column");
    assert.ok(await page.isVisible(".inbox"), "and the list into sight");
    assert.equal(await page.isVisible(".inbox-rail"), false);
    await page.click(".mainbar-wide");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("]");
    assert.equal(await wide(), "false", "] does the same when Main is enlarged");
    assert.ok(await page.isVisible(".inbox"));
  } finally {
    await context.close();
  }
});

test("at a narrow width the palette's list row also reveals the overlay over enlarged Main", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 800, height: 800 });
  try {
    await page.click(".toggle-sidebar");
    await page.click('.ws-item:has-text("Main")');
    assert.equal(await page.getAttribute("[data-main-wide]", "data-main-wide"), "true", "Main covers the body");
    assert.equal(await page.isVisible(".inbox"), false);
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 펴기]"]);
    await page.keyboard.press("Enter");
    assert.equal(await page.getAttribute("[data-main-wide]", "data-main-wide"), "false", "the row brought Main back");
    assert.ok(await page.isVisible(".inbox"), "and the overlay with it");
  } finally {
    await context.close();
  }
});

test("the palette's row opens the new-Workspace dialog: name, five layouts, a preview, a disabled 만들기, and focus that stays in", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, LAPTOP);
  const dialog = ".workspace-dialog";
  const preview = '.workspace-dialog .ws-lab:has-text("미리보기")';
  try {
    await page.keyboard.press("Control+KeyK");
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
    await page.keyboard.press("Control+KeyK");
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
    await page.keyboard.press("Control+KeyK");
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
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "새 Workspace");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".workspace-dialog", { state: "visible" });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BUTTON", "focus sits on a dialog button");
    await page.keyboard.press("]");
    assert.equal(await page.locator(".inbox-rail").count(), 0, "the dialog's key does not fold the Inbox list behind it");
    assert.equal(await page.isVisible(".workspace-dialog"), true);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".workspace-dialog", { state: "hidden" });
    await page.keyboard.press("Control+KeyK");
    await page.waitForSelector(".command-palette", { state: "visible" });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BUTTON", "focus sits on a palette row");
    await page.keyboard.press("]");
    assert.equal(await page.locator(".inbox-rail").count(), 0, "and the palette's key does not fold it either");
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
      await page.waitForSelector("aside[aria-label='Workspace'] .side-actions");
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
