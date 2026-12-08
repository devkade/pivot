// The phone shell (#151, #195), at 390×844 and 320×640 in light and dark: one thing on screen at a time, the list of
// conversations over the open one, the navigation in the top bar with no column beside the content, the content under an
// overlay inert, the list at the same scroll position when it comes back, no element past the screen's edge, and the
// composer above the on-screen keyboard.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, startConsole, type ConsoleServer, type FakeEntry, type Viewport } from "./page.ts";

const NOW = Date.now();
// A token no line can break at, to show that it wraps rather than widening the page.
const LONG_TOKEN = `https://example.invalid/${"a".repeat(160)}`;

// Every answer carries its turn's model, level and usage, so the line under it is as long as a real one.
function turns(prefix: string, count: number): FakeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}.${i + 1}`,
    at: NOW - (count - i) * 60_000,
    kind: i % 2 === 0 ? "user" : "assistant",
    text: i === count - 2 ? `${prefix} entry ${i + 1}: ${LONG_TOKEN}` : `${prefix} entry ${i + 1}: a sentence long enough to wrap on a phone.`,
    ...(i % 2 === 0
      ? {}
      : {
          model: "anthropic/claude-sonnet-4-5-20250929",
          thinkingLevel: "medium",
          usage: { input: 182_400, output: 12_820, cacheRead: 169_600, cacheWrite: 4_096, totalTokens: 368_916, cost: 1.2345 },
        }),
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

/**
 * Every drawn element that reaches past the screen's left or right edge, by name; empty when nothing does. A scroller
 * does not excuse what overflows it (the conversation's own scroller is how the line under an answer escaped the page's
 * width), except a code block, which scrolls sideways by design. A box clipped by an ancestor that itself fits is not
 * seen past the edge (an ellipsis).
 */
const overflowing = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > width) out.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} > ${width}`);
    const fitsWidth = (box: DOMRect) => box.left >= -0.5 && box.right <= width + 0.5;
    for (const node of document.querySelectorAll("#app *")) {
      if (!node.checkVisibility() || node.closest("pre")) continue;
      const box = node.getBoundingClientRect();
      if ((box.width === 0 && box.height === 0) || fitsWidth(box)) continue;
      let clipped = false;
      for (let up = node.parentElement; up && !clipped; up = up.parentElement) clipped = /hidden|clip/.test(getComputedStyle(up).overflowX) && fitsWidth(up.getBoundingClientRect());
      if (!clipped) out.push(`${node.localName}.${[...node.classList].join(".")} "${(node.textContent ?? "").slice(0, 40)}": ${box.left.toFixed(0)}..${box.right.toFixed(0)}`);
    }
    return out;
  });
const listToggle = '.topbar [aria-label="사이드바"]';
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
    test(`${viewport.width}×${viewport.height} ${colorScheme}: at load the connection and Main's newest entry show, and no element reaches past the screen's edge`, async () => {
      const { context, page } = await openConsole(browser, server.url, viewport, { colorScheme });
      try {
        await page.waitForSelector('.conv[data-view="main"] >> text=main entry 30');
        assert.equal(await heading(page), "Main", "the first screen is Main (decision D10)");
        assert.ok(await inView(page, ".conn"), "the connection state is in view");
        assert.ok(await inView(page, '.conv[data-view="main"] .conv-rows > [data-row-key="main.30"]'), "Main's newest entry is in view without scrolling");
        assert.ok(await inView(page, '.conv[data-view="main"] .conv-rows > [data-row-key="main.30"] .meta'), "the line under the newest answer is drawn inside the screen");
        assert.equal(await page.locator(".mainbar-wide").count(), 0, "the phone has no Enlarge");
        const found = (await overflowing(page)).map((line) => `Main: ${line}`);
        await page.click(listToggle);
        found.push(...(await overflowing(page)).map((line) => `the list: ${line}`));
        await page.click('.nav-item:has-text("Ticket number 1")');
        await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
        assert.ok(await page.isVisible(`text=${LONG_TOKEN.slice(0, 40)}`), "the long token is drawn");
        found.push(...(await overflowing(page)).map((line) => `a Ticket with a long token: ${line}`));
        await page.click(listToggle);
        await page.click('.nav-item:has-text("전체")');
        found.push(...(await overflowing(page)).map((line) => `All: ${line}`));
        await page.click(".panel-toggle");
        found.push(...(await overflowing(page)).map((line) => `the panel: ${line}`));
        assert.deepEqual(found, []);
      } finally {
        await context.close();
      }
    });
  }

  test(`${viewport.width} wide: the content takes the full width, and the list and Main are each one tap away from the top bar`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
      assert.equal(await page.locator(".activitybar").count(), 0, "no column of icons beside the content");
      const screens = await page.locator(".phone-screens").boundingBox();
      assert.deepEqual([screens?.x, screens?.width], [0, viewport.width], "the screens span the phone's width");
      await page.click('.topbar [aria-label="Main"]');
      assert.equal(await heading(page), "Main");
      assert.equal(await page.getAttribute('.topbar [aria-label="Main"]', "aria-current"), "page");
      await page.click(listToggle);
      assert.equal(await onTop(page), "list");
      assert.equal(await page.getAttribute(listToggle, "aria-expanded"), "true");
      await page.click('.topbar [aria-label="Main"]');
      assert.equal(await page.isVisible(".phone-list"), false, "Main from the list takes the list away");
      await page.click(".panel-toggle");
      await page.click(listToggle);
      assert.equal(await page.isVisible("#panel"), false, "the list from the panel closes the panel");
      assert.equal(await onTop(page), "list");
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: every list item opens in two taps from an open item, shows that item, and leaves no overlay over it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
      await page.click(listToggle);
      const names = await page.locator(".phone-list .nav-item .nav-title").allInnerTexts();
      assert.equal(names.length, 31, "All and the thirty Tickets; Main is a Workspace row above them");
      await page.click(".phone-list .nav-item >> nth=0");
      for (const [index, name] of names.entries()) {
        await page.click(listToggle); // tap one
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

test("the list comes back at the scroll position it was left at", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONES[1]!);
  try {
    await page.click(listToggle);
    await page.locator(".phone-list .nav-items").evaluate((list) => (list.scrollTop = list.scrollHeight));
    const left = await page.locator(".phone-list .nav-items").evaluate((list) => list.scrollTop);
    assert.ok(left > 200, "the list scrolled");
    await page.click('.nav-item:has-text("Ticket number 30")');
    await page.waitForSelector('.conv[data-view="ticket:T30"] >> text=last entry 4');
    await page.click(listToggle);
    assert.equal(await page.locator(".phone-list .nav-items").evaluate((list) => list.scrollTop), left);
    assert.ok(await inView(page, '.nav-item:has-text("Ticket number 30")'), "the Ticket just left is where it was");
  } finally {
    await context.close();
  }
});

test("while the panel or the list lies over the content, the content is inert; Escape takes the list away", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONES[0]!);
  try {
    const inert = () => page.evaluate(() => [".topbar", ".phone-screens", ".phone-item"].map((selector) => (document.querySelector(selector) as HTMLElement).inert));
    assert.deepEqual(await inert(), [false, false, false]);
    await page.click(".panel-toggle");
    assert.deepEqual(await inert(), [false, true, false], "the content under the panel; the top bar stays");
    await page.click(".panel-close");
    assert.deepEqual(await inert(), [false, false, false]);
    await page.click(listToggle);
    assert.deepEqual(await inert(), [false, false, true], "the item under the list");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".phone-list"), false);
    assert.deepEqual(await inert(), [false, false, false]);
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
    assert.deepEqual(await overflowing(page), []);
  } finally {
    await context.close();
  }
});

test("the palette's Inbox opens the phone list, its list row toggles it, and Main takes it away", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    assert.equal(await page.isVisible(".phone-list"), false, "the list starts closed");
    await page.keyboard.press("Control+KeyK");
    assert.equal(await page.locator(".palette-row").count(), 5, "the phone lists what it can do, plus 새 Workspace…; no Main sidebar toggle");
    await page.fill(".palette-query", "Inbox");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 열기", "Inbox 목록 펴기]"]);
    await page.keyboard.press("Enter");
    await page.waitForSelector(".phone-list", { state: "visible" });
    assert.equal(await page.isVisible(".command-palette"), false);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("phone-search")), true, "focus lands in the list");
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 접기]"]);
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible(".phone-list"), false, "the row closed the list");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("]");
    assert.ok(await page.isVisible(".phone-list"), "] opens the phone list");
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Main");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Main 열기"]);
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible(".phone-list"), false, "Main from the palette takes the list away");
  } finally {
    await context.close();
  }
});
test("the list shortcut leaves the phone drawer alone while the palette owns focus", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    await page.keyboard.press("Control+KeyK");
    await page.waitForSelector(".command-palette", { state: "visible" });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BUTTON", "focus sits on a palette row");
    await page.keyboard.press("]");
    assert.equal(await page.isVisible(".phone-list"), false, "the drawer stays closed behind the palette");
    assert.equal(await page.isVisible(".command-palette"), true);
  } finally {
    await context.close();
  }
});

test("folding the phone list from the palette gives focus back to a visible control", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    await page.click('.topbar [aria-label="사이드바"]');
    await page.waitForSelector(".phone-list", { state: "visible" });
    await page.focus(".phone-search");
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 목록 접기]"]);
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible(".phone-list"), false, "the row folded the list");
    assert.equal(
      await page.evaluate(() => document.activeElement?.classList.contains("composer-input")),
      true,
      "focus goes to the visible composer, not the hidden search the palette was opened from",
    );
  } finally {
    await context.close();
  }
});

test("at a phone width the new-Workspace dialog is one column with the phone's target sizes", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "새 Workspace");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".workspace-dialog", { state: "visible" });
    const cards = await page.locator(".ws-pre").evaluateAll((nodes) => nodes.slice(0, 2).map((node) => node.getBoundingClientRect().toJSON()));
    assert.equal(cards[0]?.left, cards[1]?.left, "one column: both cards start at the same left");
    assert.ok(cards[1] !== undefined && cards[0] !== undefined && cards[1].top > cards[0].top, "and the second is below the first");
    const cancel = await page.locator('.workspace-dialog button:has-text("취소")').boundingBox();
    assert.ok(cancel !== null && cancel.height >= 44, "Cancel is a 44 px phone target");
    const field = await page.locator(".ws-in").boundingBox();
    assert.ok(field !== null && field.height >= 44, "the name field is 44 px tall, so the phone does not zoom on focus");
    assert.ok(cards[0] !== undefined && cards[0].height >= 44, "a layout card is a 44 px phone target");
    const width = await page.locator(".workspace-dialog").evaluate((node) => node.getBoundingClientRect().width);
    assert.ok(width <= 390, "the dialog fits the screen");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".workspace-dialog"), false);
  } finally {
    await context.close();
  }
});

test("the phone drawer is the sidebar: the Workspace list over the Ticket list, and a row opens its session", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width: 390, height: 844 });
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
    await page.click(listToggle);
    assert.deepEqual(await page.locator(".phone-list .ws-item").allTextContents(), ["Inbox", "Main"], "the Workspace list is part of the drawer");
    assert.equal(await page.isVisible(".phone-search"), true, "the Ticket search stays under it");
    await page.click('.phone-list .nav-item:has-text("Ticket number 2")');
    assert.equal(await page.isVisible(".phone-list"), false, "a Ticket row opens its session full-screen");
    await page.click(listToggle);
    await page.click('.phone-list .ws-item:has-text("Main")');
    assert.equal(await page.isVisible(".phone-list"), false, "a Workspace row closes the drawer");
    assert.equal(await page.isVisible(".phone-item"), true);
    assert.equal(await page.isVisible(".conv[data-view=\"main\"]"), true, "Main is the open view");
  } finally {
    await context.close();
  }
});

test("the new-Workspace dialog returns focus to the phone drawer it was opened from", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    await page.click(listToggle);
    await page.focus(".phone-search");
    await page.keyboard.press("Control+KeyK");
    await page.fill(".palette-query", "새 Workspace");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".workspace-dialog", { state: "visible" });
    assert.equal(await page.isVisible(".phone-list"), true, "the drawer stays open under the dialog");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".workspace-dialog"), false);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("phone-search")), true, "focus returns to the visible search, not the inert conversation");
  } finally {
    await context.close();
  }
});
