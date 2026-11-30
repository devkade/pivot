// The phone shell (#151), at 390×844 and 320×640 in light and dark: one thing on screen at a time, the list of
// conversations over the open one, the content under an overlay inert, Back to the list at the same scroll position,
// nothing wider than the screen, and the composer above the on-screen keyboard.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, startConsole, type ConsoleServer, type FakeEntry, type Viewport } from "./page.ts";

const NOW = Date.now();
// A token no line can break at, to show that it wraps rather than widening the page.
const LONG_TOKEN = `https://example.invalid/${"a".repeat(160)}`;

function turns(prefix: string, count: number): FakeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}.${i + 1}`,
    at: NOW - (count - i) * 60_000,
    kind: i % 2 === 0 ? "user" : "assistant",
    text: i === count - 2 ? `${prefix} entry ${i + 1}: ${LONG_TOKEN}` : `${prefix} entry ${i + 1}: a sentence long enough to wrap on a phone.`,
  }));
}

// Enough Tickets in flight that the list scrolls on either phone.
const TICKETS = Array.from({ length: 30 }, (_, i) => ({ ticketId: `T${i + 1}`, title: `Ticket number ${i + 1}`, status: "working", updatedAt: NOW - i * 3_600_000 }));

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({ tickets: TICKETS, entries: { main: turns("main", 30), T1: turns("ticket", 20), T30: turns("last", 4) } });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const PHONES: readonly Viewport[] = [
  { width: 390, height: 844 },
  { width: 320, height: 640 },
];

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const heading = (page: Page) => page.locator("h1").textContent();
/** Whether `selector`'s box lies wholly inside the visual viewport. */
const inView = (page: Page, selector: string) =>
  page.locator(selector).evaluate((node) => {
    const box = node.getBoundingClientRect();
    const view = window.visualViewport!;
    return box.height > 0 && box.top >= view.offsetTop && box.bottom <= view.offsetTop + view.height + 0.5 && box.left >= 0 && box.right <= view.width + 0.5;
  });
/** What a tap at the middle of the screens area lands on: the open item, the list over it, or something left over. */
const onTop = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector(".phone-screens")!.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit?.closest(".phone-list") ? "list" : hit?.closest(".phone-item") ? "item" : "other";
  });

for (const viewport of PHONES) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${viewport.width}×${viewport.height} ${colorScheme}: at load the connection and Main's newest entry show, and no screen is wider than the phone`, async () => {
      const { context, page } = await openConsole(browser, server.url, viewport, { colorScheme });
      try {
        await page.waitForSelector('.conv[data-view="main"] >> text=main entry 30');
        assert.equal(await heading(page), "Main", "the first screen is Main until decision D10");
        assert.ok(await inView(page, ".conn"), "the connection state is in view");
        assert.ok(await inView(page, '.conv[data-view="main"] .conv-rows > [data-row-key="main.30"]'), "Main's newest entry is in view without scrolling");
        assert.equal(await page.locator(".mainbar-wide").count(), 0, "the phone has no Enlarge");
        assert.ok(await fits(page), "Main");
        await page.click('.activitybar [aria-label="목록"]');
        assert.ok(await fits(page), "the list");
        await page.click('.nav-item:has-text("Ticket number 1")');
        await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
        assert.ok(await page.isVisible(`text=${LONG_TOKEN.slice(0, 40)}`), "the long token is drawn");
        assert.ok(await fits(page), "a Ticket with a long token");
        await page.click('.activitybar [aria-label="목록"]');
        await page.click('.nav-item:has-text("전체")');
        assert.ok(await fits(page), "All");
        await page.click(".panel-toggle");
        assert.ok(await fits(page), "the panel");
      } finally {
        await context.close();
      }
    });
  }

  test(`${viewport.width} wide: every list item opens in two taps from an open item, shows that item, and leaves no overlay over it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
      await page.click(".phone-back");
      const names = await page.locator(".phone-list .nav-item .nav-title").allInnerTexts();
      assert.equal(names.length, 32, "Main, All and the thirty Tickets");
      await page.click(".phone-list .nav-item >> nth=0");
      for (const [index, name] of names.entries()) {
        await page.click(".phone-back"); // tap one
        assert.equal(await onTop(page), "list");
        assert.equal(await page.locator(".phone-item").evaluate((node) => (node as HTMLElement).inert), true, "the item under the list is inert");
        await page.locator(".phone-list .nav-item").nth(index).click(); // tap two
        assert.equal(await heading(page), name);
        assert.equal(await page.isVisible(".phone-list"), false, `${name}: the list is gone`);
        assert.equal(await onTop(page), "item", `${name}: a tap lands on the item`);
      }
    } finally {
      await context.close();
    }
  });
}

test("Back returns to the list at the scroll position it was left at", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONES[1]!);
  try {
    await page.click('.activitybar [aria-label="목록"]');
    await page.locator(".phone-list").evaluate((list) => (list.scrollTop = list.scrollHeight));
    const left = await page.locator(".phone-list").evaluate((list) => list.scrollTop);
    assert.ok(left > 200, "the list scrolled");
    await page.click('.nav-item:has-text("Ticket number 30")');
    await page.waitForSelector('.conv[data-view="ticket:T30"] >> text=last entry 4');
    await page.click(".phone-back");
    assert.equal(await page.locator(".phone-list").evaluate((list) => list.scrollTop), left);
    assert.ok(await inView(page, '.nav-item:has-text("Ticket number 30")'), "the Ticket just left is where it was");
  } finally {
    await context.close();
  }
});

test("while the panel or the list lies over the content, the content is inert; Escape takes the list away", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONES[0]!);
  try {
    const inert = () => page.evaluate(() => [".topbar", ".activitybar", ".phone-screens", ".phone-item"].map((selector) => (document.querySelector(selector) as HTMLElement).inert));
    assert.deepEqual(await inert(), [false, false, false, false]);
    await page.click(".panel-toggle");
    assert.deepEqual(await inert(), [false, true, true, false], "the activity bar and the content under the panel; the top bar stays");
    await page.click(".panel-close");
    assert.deepEqual(await inert(), [false, false, false, false]);
    await page.click(".phone-back");
    assert.deepEqual(await inert(), [false, false, false, true], "the item under the list");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".phone-list"), false);
    assert.deepEqual(await inert(), [false, false, false, false]);
  } finally {
    await context.close();
  }
});

test("the skip link lands in what is in front: the screens, or the panel while it lies over them", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONES[0]!);
  const skipTo = async () => {
    await page.focus(".skip-link");
    await page.keyboard.press("Enter");
    return page.evaluate(() => {
      const focused = document.activeElement as HTMLElement;
      return { in: focused.closest(".panel") ? "panel" : focused.closest(".phone-screens") ? "screens" : focused.className, usable: focused.closest("[inert]") === null };
    });
  };
  try {
    assert.deepEqual(await skipTo(), { in: "screens", usable: true });
    await page.click(".panel-toggle");
    assert.deepEqual(await skipTo(), { in: "panel", usable: true }, "the screens are inert under the panel");
  } finally {
    await context.close();
  }
});

test("with the on-screen keyboard open, the composer stays above it and only the conversation gives up height", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONES[0]!);
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
    await page.focus(".composer-input");
    // What a phone's keyboard does: the visual viewport shrinks (and the browser may scroll it), the layout viewport
    // does not. The page hears it as the visual viewport's resize and scroll events.
    await page.evaluate(() => {
      const view = window.visualViewport!;
      Object.defineProperty(view, "height", { configurable: true, get: () => 420 });
      Object.defineProperty(view, "offsetTop", { configurable: true, get: () => 60 });
      view.dispatchEvent(new Event("resize"));
      view.dispatchEvent(new Event("scroll"));
    });
    assert.ok(await inView(page, ".composer"), "the composer is inside what the keyboard leaves");
    assert.ok(await inView(page, ".topbar"), "the bar stays at the top of what shows");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("composer-input")), true, "the input keeps focus");
    assert.ok(await fits(page));
  } finally {
    await context.close();
  }
});
