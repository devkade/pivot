// The desktop frame's adjustable columns: the Workspace sidebar and the right tab area each have a boundary a person
// can drag, move with the arrow keys, or put back to its default with a double-click. The width is kept between visits,
// never below the pane's minimum (a drag 40 px past it folds the pane), and never so wide that the body loses its room
// to read and write in. Checked in Chrome at 1440 and 1280 wide.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, moveTabToArea, openConsole, startConsole, type ConsoleServer, type FakeEntry, type Viewport } from "./page.ts";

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

/** Opens the desktop on T1, moves Main into the right area, and waits for the three columns to have drawn. */
async function open(browser: Browser, viewport: Viewport): Promise<{ page: Page; close: () => Promise<void> }> {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
  await page.waitForSelector('.conv[data-view="ticket:T1"]');
  await moveTabToArea(page, "main", "right");
  await page.click(".left-tickets");
  await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")');
  await page.waitForSelector('aside.mainbar .conv[data-view="main"]');
  await page.waitForSelector(gutterOf("sidebar"));
  await page.waitForSelector(gutterOf("right"));
  return { page, close: () => context.close() };
}

test("each boundary drags its pane, and a double-click puts its default width back", async () => {
  const { page, close } = await open(browser, WIDE);
  try {
    // A boundary is a real separator a screen reader can name and read.
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "role"), "separator");
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "aria-orientation"), "vertical");
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "aria-valuemin"), "180");
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "aria-valuenow"), "248");
    // The right area opens on the body's width: 1440 less the 248 px sidebar, halved.
    assert.equal(await page.getAttribute(gutterOf("right"), "aria-valuenow"), "596");

    await drag(page, "sidebar", 40);
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 288, "the Workspace sidebar follows the pointer");
    assert.equal(await page.getAttribute(gutterOf("sidebar"), "aria-valuenow"), "288");
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 576, "the right area keeps matching the body");
    await page.dblclick(gutterOf("sidebar"));
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 248, "a double-click restores the default");

    await drag(page, "right", -40);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 620, "it follows the pointer out of its column, to its cap");
    await page.dblclick(gutterOf("right"));
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 596, "a double-click puts it back on the body's width");
    assert.equal(Math.round(await widthOf(page, "main.body")), 596);
  } finally {
    await close();
  }
});

test("the widths are kept for the next visit", async () => {
  const { page, close } = await open(browser, WIDE);
  try {
    await drag(page, "sidebar", 8);
    await drag(page, "right", 8);
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"]');
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 256);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 584, "the width the drag chose, not the body's");
  } finally {
    await close();
  }
});

test("a drag stops at the minimum, a drag 40 px past it folds the pane, and the arrow keys move it in steps", async () => {
  const { page, close } = await open(browser, WIDE);
  try {
    // 90 px takes the sidebar's 248 to 158, past its minimum but not far enough past to fold: it stops at 180.
    await drag(page, "sidebar", -90);
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 180, "the minimum holds");
    await page.focus(gutterOf("sidebar"));
    await page.keyboard.press("ArrowRight");
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 204, "→ widens it 24 px");
    await page.keyboard.press("ArrowLeft");
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 180);
    await page.keyboard.press("Enter");
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 248, "Enter restores the default");

    // 200 px takes the sidebar well past the fold distance: the drag folds it.
    await drag(page, "sidebar", -200);
    assert.equal(await page.isVisible("aside.sidebar"), false, "a drag past the minimum folds the pane");
    await page.click('.tabbar .toggle-sidebar[aria-expanded="false"]');
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 248, "the width it had is still there");

    // The right area has a minimum of its own; the arrow that grows the pane widens it, and a drag past the minimum folds
    // the area away. It starts on the body's width (596 here), so 336 px back is exactly what reaches its 260 px minimum.
    await drag(page, "right", 336);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 260, "its minimum holds");
    await page.focus(gutterOf("right"));
    await page.keyboard.press("ArrowLeft");
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 284, "← widens it from its left boundary");
    await page.keyboard.press("Enter");
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 596, "Enter puts it back on the body's width");
    await drag(page, "right", 400);
    assert.equal(await page.isVisible("aside.mainbar"), false, "a drag past the minimum folds the area away");
    await page.click('.body-bar .toggle-main[aria-expanded="false"]');
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 596);
  } finally {
    await close();
  }
});

test("the centre tab bar, location bar and document stack between the sidebars", async () => {
  const { page, close } = await open(browser, WIDE);
  try {
    const body = await page.locator("main.body").boundingBox();
    const tabs = await page.locator(".body-bar").boundingBox();
    const location = await page.locator("main.body .location-bar").boundingBox();
    const content = await page.locator("#body-panel").boundingBox();
    assert.ok(body && tabs && location && content);
    assert.equal(tabs.x, body.x);
    assert.equal(tabs.width, body.width);
    assert.equal(location.y, tabs.y + tabs.height);
    assert.equal(content.y, location.y + location.height);
    assert.equal(await page.locator(".gutter").count(), 2);
  } finally {
    await close();
  }
});

test("saved wide sidebars give the centre its reading width on a smaller window", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width: 1230, height: 800 });
  try {
    await page.evaluate(() => {
      // The saved layout names both areas, as a visit that moved Main to the right and made it wide leaves it.
      localStorage.setItem("pivot.sidebar.width", "360");
      localStorage.setItem("pivot.tab-layout", JSON.stringify({ version: 1, areas: { center: { tabs: ["#/ticket/T1"], activeKey: "ticket:T1" }, right: { tabs: ["#/main"], activeKey: "main" } }, focusedArea: "center", rightCollapsed: false, rightWidth: 620 }));
    });
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"]');
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 360);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 540);
    assert.ok((await widthOf(page, "main.body")) >= 330);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    await context.close();
  }
});

test("pane caps and the centre reading width stop a drag, without sideways scrolling", async () => {
  const { page, close } = await open(browser, LAPTOP);
  try {
    await drag(page, "sidebar", 300);
    assert.equal(Math.round(await widthOf(page, "aside.sidebar")), 360);
    await drag(page, "right", -500);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 590);
    assert.ok((await widthOf(page, "main.body")) >= 330);
    await page.dblclick(gutterOf("sidebar"));
    await drag(page, "right", -500);
    assert.equal(Math.round(await widthOf(page, "aside.mainbar")), 620);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    await close();
  }
});
