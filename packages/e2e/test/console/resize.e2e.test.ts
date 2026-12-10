// The desktop frame's adjustable columns: the Workspace sidebar, the Inbox list and Main each have a boundary a person
// can drag, move with the arrow keys, or put back to its default with a double-click. The width is kept between visits,
// never below the pane's minimum (a drag 40 px past it folds the pane), and never so wide that the body loses its room
// to read and write in. Checked in Chrome at 1440 and 1280 wide.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, startConsole, type ConsoleServer, type FakeEntry, type Viewport } from "./page.ts";

function turns(prefix: string, count: number): FakeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}.${i + 1}`,
    at: 1_000_000 + i * 1000,
    kind: i % 2 === 0 ? "user" : "assistant",
    text: `${prefix} entry ${i + 1}: a sentence long enough to wrap onto a second line in a column.`,
  }));
}

const WIDE: Viewport = { width: 1440, height: 900 };
const LAPTOP: Viewport = { width: 1280, height: 800 };

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  const now = Date.now();
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: now },
      { ticketId: "T2", title: "Write the notes", status: "working", updatedAt: now - 1000 },
    ],
    entries: { main: turns("main", 10), T1: turns("ticket", 6), T2: turns("notes", 4) },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const gutterOf = (pane: string) => `[data-gutter="${pane}"]`;
const widthOf = (page: Page, selector: string) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().width);

/** Presses the boundary at the middle of its box and moves the pointer `dx` px horizontally. */
async function drag(page: Page, pane: string, dx: number) {
  const box = await page.locator(gutterOf(pane)).boundingBox();
  assert.ok(box !== null, `${pane} has a boundary to drag`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
}

/** Opens the desktop on T1 and waits for the three columns to have drawn. */
async function open(browser: Browser, viewport: Viewport): Promise<{ page: Page; close: () => Promise<void> }> {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
  await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")');
  await page.waitForSelector('.conv[data-view="ticket:T1"]');
  await page.waitForSelector(gutterOf("sidebar"));
  await page.waitForSelector(gutterOf("inbox"));
  await page.waitForSelector(gutterOf("main"));
  return { page, close: () => context.close() };
}

test("each boundary drags its pane, and a double-click puts its default width back", async () => {
  const { page, close } = await open(browser, WIDE);
  try {
    // A boundary is a real separator a screen reader can name and read.
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "role"), "separator");
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "aria-orientation"), "vertical");
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "aria-valuemin"), "180");
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "aria-valuenow"), "232");
    assert.equal(await page.getAttribute(gutterOf("main"), "aria-valuenow"), "380");

    await drag(page, "sidebar", 40);
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 272, "the Workspace sidebar follows the pointer");
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "aria-valuenow"), "272");
    await page.dblclick(gutterOf("sidebar"));
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 232, "a double-click restores the default");

    await drag(page, "inbox", 60);
    assert.equal(Math.round(await widthOf(page, "aside.inbox")), 348, "the Inbox list follows the pointer");
    await page.dblclick(gutterOf("inbox"));
    assert.equal(Math.round(await widthOf(page, "aside.inbox")), 288);

    await drag(page, "main", -40);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 420, "Main follows the pointer out of its column");
    await page.dblclick(gutterOf("main"));
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 380);
  } finally {
    await close();
  }
});

test("the widths are kept for the next visit", async () => {
  const { page, close } = await open(browser, WIDE);
  try {
    await drag(page, "sidebar", 8);
    await drag(page, "inbox", 16);
    await drag(page, "main", 8);
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"]');
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 240);
    assert.equal(Math.round(await widthOf(page, "aside.inbox")), 304);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 372);
  } finally {
    await close();
  }
});

test("a drag stops at the minimum, a drag 40 px past it folds the pane, and the arrow keys move it in steps", async () => {
  const { page, close } = await open(browser, WIDE);
  try {
    // 70 px takes the sidebar's 232 to 162, past its minimum but not far enough past to fold: it stops at 180.
    await drag(page, "sidebar", -70);
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 180, "the minimum holds");
    await page.focus(gutterOf("sidebar"));
    await page.keyboard.press("ArrowRight");
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 204, "→ widens it 24 px");
    await page.keyboard.press("ArrowLeft");
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 180);
    await page.keyboard.press("Enter");
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 232, "Enter restores the default");

    // 200 px takes the sidebar well past the fold distance: the drag folds it.
    await drag(page, "sidebar", -200);
    assert.equal(await page.isVisible("aside.sidebar"), false, "a drag past the minimum folds the pane");
    await page.click(".toggle-sidebar");
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 232, "the width it had is still there");

    // The Inbox keeps its rail when the same gesture folds it.
    await drag(page, "inbox", -200);
    assert.ok(await page.isVisible(".inbox-rail"), "a drag past the minimum folds the Inbox to its rail");
    await page.click(".inbox-rail");
    assert.equal(Math.round(await widthOf(page, "aside.inbox")), 288);
    await drag(page, "inbox", -100);
    assert.equal(Math.round(await widthOf(page, "aside.inbox")), 200, "the Inbox minimum holds");

    // Main has a minimum of its own; the arrow that grows the pane widens it, and the drag past the minimum hides it.
    await drag(page, "main", 120);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 260, "Main's minimum holds");
    await page.focus(gutterOf("main"));
    await page.keyboard.press("ArrowLeft");
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 284, "← widens Main from its left boundary");
    await page.keyboard.press("Enter");
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 380);
    await drag(page, "main", 200);
    assert.equal(await page.isVisible("aside.mainbar"), false, "a drag past the minimum hides Main");
    await page.click(".toggle-main");
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 380);
  } finally {
    await close();
  }
});

test("the body bar spans above the Inbox and the Ticket column, and both start under it", async () => {
  const { page, close } = await open(browser, WIDE);
  const boxOf = (selector: string) => page.locator(selector).boundingBox();
  const near = (a: number | undefined, b: number | undefined) => Math.abs((a ?? 0) - (b ?? Number.POSITIVE_INFINITY)) <= 1;
  try {
    const body = await boxOf("main.body");
    const bar = await boxOf(".body-bar");
    const inbox = await boxOf("aside.inbox");
    const content = await boxOf(".body-col");
    const location = await boxOf(".location-bar");
    assert.ok(body !== null && bar !== null && inbox !== null && content !== null && location !== null);
    assert.ok(near(bar.y, body.y) && near(bar.x, body.x), "the bar is the body's top row");
    assert.ok(near(inbox.y, bar.y + bar.height), "the Inbox column starts under the bar");
    assert.ok(near(content.y, bar.y + bar.height), "the Ticket column starts under the bar too");
    assert.ok(near(content.x, inbox.x + inbox.width), "the Ticket column begins after the Inbox list");
    assert.ok(near(location.y, content.y), "the location bar heads the Ticket column");

    // Folded to the rail, the rail is still under the bar and the bar keeps its place.
    await page.click(".inbox-fold");
    const rail = await boxOf(".inbox-rail");
    const foldedBar = await boxOf(".body-bar");
    assert.ok(rail !== null && foldedBar !== null);
    assert.ok(near(rail.y, foldedBar.y + foldedBar.height), "the rail starts under the bar");
    assert.ok(near(foldedBar.x, body.x), "the bar still spans the body");
  } finally {
    await close();
  }
});

test("a folded Inbox's 40 px rail is part of the reading width", async () => {
  // The review's case: 1230 px wide, saved sidebar 360 and Main 560, Inbox folded. Without the rail in the room, the fit
  // shrinks Main only to 540 and leaves the body row 330, so the Ticket column is 290 px; with it, Main is 500 and the
  // Ticket keeps 330.
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width: 1230, height: 800 });
  try {
    await page.evaluate(() => {
      localStorage.setItem("pivot.sidebar.width", "360");
      localStorage.setItem("pivot.main.width", "560");
      localStorage.setItem("pivot.inbox.hidden", "1");
    });
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"]');
    await page.waitForSelector(".inbox-rail");
    assert.equal(Math.round(await widthOf(page, ".inbox-rail")), 40, "the rail takes 40 px");
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 500, "Main gives back the rail's width with the rest");
    assert.ok((await widthOf(page, ".body-col")) >= 330, "the Ticket column keeps its 330 px, not the body row's 370");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing scrolls sideways");
  } finally {
    await context.close();
  }
});

test("no drag squeezes the Ticket column below its reading width, and the page never scrolls sideways", async () => {
  const { page, close } = await open(browser, LAPTOP);
  try {
    // At 1280, the Ticket column's 330 px leaves the Inbox list 338 px however far its boundary is dragged.
    await drag(page, "inbox", 300);
    assert.equal(Math.round(await widthOf(page, "aside.inbox")), 338, "the drag stops where the Ticket column's room ends");
    assert.ok((await widthOf(page, ".body-col")) >= 330, "the Ticket column keeps its 330 px");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing scrolls sideways");
  } finally {
    await close();
  }
});
