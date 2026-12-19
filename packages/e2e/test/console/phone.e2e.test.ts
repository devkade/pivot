// The v29p phone frame: Main in the centre of a first visit, two drawers (the left sidebar and the right tab area) above an
// inert open view, accessible navigation, and content that fits 390×844 and 320×640 in either theme, including while the
// visual viewport shrinks for the keyboard.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, MAIN_IN_RIGHT, openConsole, startConsole, type ConsoleServer, type FakeEntry, type Viewport } from "./page.ts";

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
const overflowing = (page: Page, root = "#app") =>
  page.evaluate((root) => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > width) out.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} > ${width}`);
    const fitsWidth = (box: DOMRect) => box.left >= -0.5 && box.right <= width + 0.5;
    for (const node of document.querySelectorAll(`${root} *`)) {
      if (!node.checkVisibility() || node.closest("pre, .sr-only")) continue;
      const box = node.getBoundingClientRect();
      if ((box.width === 0 && box.height === 0) || fitsWidth(box)) continue;
      let clipped = false;
      for (let up = node.parentElement; up && !clipped; up = up.parentElement) clipped = /hidden|clip/.test(getComputedStyle(up).overflowX) && fitsWidth(up.getBoundingClientRect());
      if (!clipped) out.push(`${node.localName}.${[...node.classList].join(".")} "${(node.textContent ?? "").slice(0, 40)}": ${box.left.toFixed(0)}..${box.right.toFixed(0)}`);
    }
    return out;
  }, root);
const listToggle = '.tabbar .drawer-left-toggle';
const heading = (page: Page) => page.locator("h1").textContent();
/** Whether `selector`'s box lies wholly inside the visual viewport. */
const inView = (page: Page, selector: string) =>
  page.locator(selector).evaluate((node) => {
    const box = node.getBoundingClientRect();
    const view = window.visualViewport!;
    return box.height > 0 && box.top >= view.offsetTop && box.bottom <= view.offsetTop + view.height + 0.5 && box.left >= 0 && box.right <= view.width + 0.5;
  });
/** What a tap at the middle of the open view lands on. */
const onTop = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector(".phone-item")!.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit?.closest(".drawer-left") ? "left" : hit?.closest(".drawer-right") ? "right" : hit?.closest(".phone-item") ? "item" : "other";
  });

for (const viewport of PHONES) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${viewport.width}×${viewport.height} ${colorScheme}: the new tab, drawers, Ticket and settings fit the screen`, async () => {
      const { context, page } = await openConsole(browser, server.url, viewport, { colorScheme });
      try {
        await page.waitForSelector('.phone-item .conv[data-view="main"] >> text=main entry 30');
        assert.equal(await page.locator("h1.phone-heading.sr-only").count(), 1);
        assert.equal(await page.locator("h1").count(), 1, "the drawer brand does not add a heading");
        const found = (await overflowing(page)).map((line) => `Main: ${line}`);
        await page.click('.drawer-right-toggle');
        await page.waitForSelector("#phone-right .empty-area");
        found.push(...(await overflowing(page)).map((line) => `right drawer: ${line}`));
        assert.equal(await page.locator('#phone-right .conv[data-view="main"]').count(), 0, "Main is in the centre, and its drawer holds no second copy");
        await page.click(listToggle);
        assert.ok(await inView(page, "#phone-left .conn"));
        found.push(...(await overflowing(page)).map((line) => `left drawer: ${line}`));
        await page.click('#phone-left .left-tickets');
        await page.click('#phone-left .nav-item:has-text("Ticket number 1")');
        await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
        assert.ok(await page.isVisible(`text=${LONG_TOKEN.slice(0, 40)}`));
        found.push(...(await overflowing(page)).map((line) => `Ticket: ${line}`));
        await page.keyboard.press("Control+Comma");
        await page.waitForSelector(".settings-page");
        found.push(...(await overflowing(page, ".settings-page")).map((line) => `settings: ${line}`));
        assert.deepEqual(found, []);
      } finally {
        await context.close();
      }
    });
  }

  test(`${viewport.width} wide: the full-width view has left and right drawers one tap away`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
      const content = await page.locator(".phone-item").boundingBox();
      assert.deepEqual([content?.x, content?.width], [0, viewport.width]);
      assert.equal(await page.getAttribute(listToggle, "aria-controls"), "phone-left");
      assert.equal(await page.getAttribute('.drawer-right-toggle', "aria-controls"), "phone-right");
      await page.click('.drawer-right-toggle');
      assert.equal(await onTop(page), "right");
      assert.equal(await page.getAttribute('.drawer-right-toggle', "aria-expanded"), "true");
      assert.equal(await heading(page), "T-1 · Ticket number 1", "opening Main's drawer keeps the centre view");
      await page.click(listToggle);
      assert.equal(await onTop(page), "left");
      assert.equal(await page.isVisible("#phone-right"), false);
      assert.equal(await page.getAttribute(listToggle, "aria-expanded"), "true");
      await page.click('#phone-left .toggle-settings');
      await page.waitForSelector(".settings-page");
      await page.click(".settings-back");
      assert.equal(await page.isVisible(".settings-page"), false);
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: each Ticket row opens its view and closes the left drawer`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
      await page.click(listToggle);
      await page.click('#phone-left .left-tickets');
      const names = await page.locator("#phone-left .nav-item .nav-title").allInnerTexts();
      assert.equal(names.length, 30, "thirty Tickets, with no All row above them");
      await page.keyboard.press("Escape");
      for (const [index, name] of names.entries()) {
        await page.click(listToggle);
        assert.equal(await onTop(page), "left");
        assert.equal(await page.locator(".phone-item").evaluate((node) => (node as HTMLElement).inert), true);
        await page.locator("#phone-left .nav-item").nth(index).click();
        assert.equal(await heading(page), `T-${index + 1} · ${name}`);
        assert.equal(await page.isVisible("#phone-left"), false, `${name}: the drawer closes`);
        assert.equal(await onTop(page), "item", `${name}: a tap lands on the view`);
      }
    } finally {
      await context.close();
    }
  });
}

for (const viewport of PHONES) {
  test(`${viewport.width} wide: compact composers keep 44 px controls and 16 px fields`, async () => {
    // Main in the right area, as a visit that moved it there leaves it: the drawer's composer is Main's.
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, { storage: MAIN_IN_RIGHT });
    try {
      const composer = page.locator('.phone-item .composer');
      await composer.waitFor();
      const box = await composer.boundingBox();
      assert.ok(box !== null && box.height <= 105, `empty Ticket composer is at most 105 px: ${box?.height}`);
      assert.equal(await composer.locator('.composer-to').isVisible(), false, 'no ambiguous arrow chip on the phone');
      const recipient = composer.getByRole('combobox', { name: '받는 대상' });
      assert.equal(await recipient.inputValue(), 'ticket');
      const pill = composer.locator('.composer-recipient');
      assert.deepEqual(await pill.locator('span').allTextContents(), ['Executor', '⌄']);
      await recipient.focus();
      assert.equal(await pill.evaluate(node => getComputedStyle(node).outlineWidth), '2px', 'the visible pill shows focus for its native picker');
      assert.deepEqual(await recipient.locator('option').allTextContents(), ['Executor', 'Main']);
      const recipientBox = await recipient.boundingBox();
      const footer = await composer.locator('.composer-foot').boundingBox();
      assert.ok(recipientBox !== null && footer !== null && recipientBox.y >= footer.y, 'recipient is in the model/thinking footer');
      await recipient.selectOption('main');
      assert.equal(await pill.locator('span').first().textContent(), 'Main');
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.phone-item .composer-input')!.placeholder.startsWith('Main에게'));
      await recipient.selectOption('ticket');
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.phone-item .composer-input')!.placeholder.startsWith('Executor에게'));
      const input = composer.locator('.composer-input');
      assert.equal(await input.evaluate(node => getComputedStyle(node).fontSize), '16px', 'no focus zoom');
      for (const selector of ['.recipient-select', '.composer-send', '.model-toggle', '.thinking-toggle']) {
        const control = composer.locator(selector);
        const size = await control.boundingBox();
        assert.ok(size !== null && size.width >= 44 && size.height >= 44, `${selector} keeps the phone target`);
      }
      await input.fill(Array.from({ length: 30 }, () => 'A longer phone draft').join('\n'));
      assert.ok((await input.boundingBox())!.height <= 160, 'long drafts stop growing at 160 px');
      assert.deepEqual(await overflowing(page), []);
      await page.click('.drawer-right-toggle');
      const main = await page.locator('#phone-right .composer').boundingBox();
      assert.ok(main !== null && main.height <= 105, `Main composer is at most 105 px: ${main?.height}`);
    } finally {
      await context.close();
    }
  });
}

test("touch opens the searchable shortcut sheet without a composer hint", async () => {
  const { context, page } = await openConsole(browser, server.url, PHONES[0]!, { hasTouch: true });
  try {
    assert.equal(await page.locator(".composer-hints").count(), 0);
    await page.tap(".drawer-left-toggle");
    await page.waitForSelector("#phone-left");
    const shortcuts = page.getByRole("button", { name: "키보드 단축키" });
    assert.equal(await shortcuts.isVisible(), true);
    await shortcuts.tap();
    await page.getByRole("dialog", { name: "키보드 단축키" }).waitFor();
    await page.getByRole("searchbox", { name: "단축키 검색" }).fill("보내기");
    await page.waitForSelector('.shortcuts-sheet .shortcut:has-text("보내기")');
    await page.tap(".shortcuts", { position: { x: 5, y: 5 } });
    await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
  } finally {
    await context.close();
  }
});

test("either drawer makes the open view inert; Escape and the scrim close it", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONES[0]!);
  try {
    const inert = () => page.locator(".phone-item").evaluate((node) => (node as HTMLElement).inert);
    assert.equal(await inert(), false);
    for (const side of ["left", "right"]) {
      await page.click(`.drawer-${side}-toggle`);
      assert.equal(await inert(), true);
      await page.keyboard.press("Escape");
      assert.equal(await page.isVisible(`#phone-${side}`), false);
      assert.equal(await inert(), false);
      await page.click(`.drawer-${side}-toggle`);
      await page.locator(".scrim").click({ position: { x: side === "left" ? 385 : 5, y: 100 } });
      assert.equal(await page.isVisible(`#phone-${side}`), false);
      assert.equal(await inert(), false);
    }
  } finally {
    await context.close();
  }
});

test("the skip link lands in the open view", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONES[0]!);
  const skipTo = async () => {
    await page.focus(".skip-link");
    await page.keyboard.press("Enter");
    return page.evaluate(() => {
      const focused = document.activeElement as HTMLElement;
      return { in: focused.closest(".phone-item") ? "item" : focused.className, usable: focused.closest("[inert]") === null };
    });
  };
  try {
    assert.deepEqual(await skipTo(), { in: "item", usable: true });
  } finally {
    await context.close();
  }
});

test("with the on-screen keyboard open, the composer stays above it and only the conversation gives up height", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONES[0]!);
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 20');
    await page.focus('.composer[data-view="ticket:T1"] .composer-input');
    // What a phone's keyboard does: the visual viewport shrinks (and the browser may scroll it), the layout viewport
    // does not. The page hears it as the visual viewport's resize and scroll events.
    await page.evaluate(() => {
      const view = window.visualViewport!;
      Object.defineProperty(view, "height", { configurable: true, get: () => 420 });
      Object.defineProperty(view, "offsetTop", { configurable: true, get: () => 60 });
      view.dispatchEvent(new Event("resize"));
      view.dispatchEvent(new Event("scroll"));
    });
    assert.ok(await inView(page, '.composer[data-view="ticket:T1"]'), "the composer is inside what the keyboard leaves");
    assert.ok(await inView(page, ".frame > .tabbar"), "the bar stays at the top of what shows");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("composer-input")), true, "the input keeps focus");
    assert.deepEqual(await overflowing(page), []);
  } finally {
    await context.close();
  }
});

test("the palette opens and folds Inbox, and opens Main as a centre tab", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    assert.equal(await page.isVisible("#phone-left"), false);
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "Inbox");
    assert.deepEqual(await page.locator(".palette-row").allTextContents(), ["Inbox 열기", "Inbox 목록 펴기]"]);
    await page.keyboard.press("Enter");
    await page.waitForSelector("#phone-left", { state: "visible" });
    assert.equal(await page.getAttribute("#phone-left .left-inbox", "aria-selected"), "true");
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible("#phone-left"), false);
    // A fold key works outside a field: the palette hands focus back to the composer, which would type the bracket.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("]");
    assert.ok(await page.isVisible("#phone-left"));
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "Main");
    await page.keyboard.press("Enter");
    await page.waitForSelector('.phone-item .conv[data-view="main"]');
    assert.equal(await page.isVisible("#phone-left"), false);
    assert.equal(await page.isVisible('.phone-item .conv[data-view="main"]'), true);
    assert.equal(await page.locator('.body-tabs [role="tab"][aria-selected="true"]').textContent(), "Main");
  } finally {
    await context.close();
  }
});
test("the list shortcut leaves the phone drawer alone while the palette owns focus", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.waitForSelector(".command-palette", { state: "visible" });
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BUTTON", "focus sits on a palette row");
    await page.keyboard.press("]");
    assert.equal(await page.isVisible("#phone-left"), false, "the drawer stays closed behind the palette");
    assert.equal(await page.isVisible(".command-palette"), true);
  } finally {
    await context.close();
  }
});

test("folding Inbox from the palette gives focus back to a visible control", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width: 390, height: 844 });
  try {
    await page.click(listToggle);
    await page.focus("#phone-left .left-inbox");
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "Inbox 목록");
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible("#phone-left"), false);
    assert.equal(await page.evaluate(() => {
      const active = document.activeElement;
      return active instanceof HTMLElement && active !== document.body && active.checkVisibility() && active.closest("[inert]") === null;
    }), true, "focus returns to a usable control");
  } finally {
    await context.close();
  }
});

test("at a phone width the new-Workspace dialog is one column with the phone's target sizes", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    await page.keyboard.press("ControlOrMeta+KeyK");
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

test("the left drawer has Inbox, Tickets, Main and a workspace foot; Main opens a centre tab", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width: 390, height: 844 });
  try {
    await page.click(listToggle);
    assert.equal(await page.getAttribute("#phone-left .left-inbox", "aria-selected"), "true");
    assert.equal(await page.isVisible("#phone-left .lfoot .brand"), true);
    assert.equal(await page.isVisible("#phone-left .lfoot .toggle-settings"), true);
    await page.click("#phone-left .left-tickets");
    assert.equal(await page.isVisible("#phone-left .title-search"), true);
    await page.click('#phone-left .nav-item:has-text("Ticket number 2")');
    assert.equal(await page.isVisible("#phone-left"), false);
    await page.click(listToggle);
    await page.click('#phone-left .lnav');
    assert.equal(await page.isVisible("#phone-left"), false);
    assert.equal(await page.isVisible('.phone-item .conv[data-view="main"]'), true);
    assert.equal(await page.locator('.body-tabs [role="tab"][aria-selected="true"]').textContent(), "Main");
    // The right drawer is the desktop's right tab area: it holds tabs of its own, and says so when it has none.
    await page.click(".drawer-right-toggle");
    assert.equal(await page.isVisible("#phone-right .empty-area"), true, "an empty right area says it holds nothing");
    assert.equal(await page.locator('#phone-right .conv[data-view="main"]').count(), 0, "Main is in the centre, and not twice");
    await page.keyboard.press("Escape");
    // The job list opens as a tab in the centre, and can then be moved into the drawer's area.
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "작업 목록");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".phone-item .jobs-pane");
    assert.equal(await page.locator('.body-tabs [role="tab"][aria-selected="true"]').textContent(), "작업");
    const jobTab = page.locator('.tab:has(> .tab-label[data-view="jobs"])');
    await jobTab.locator("summary.tab-more").click();
    await jobTab.locator('[role="menuitem"]:has-text("오른쪽으로 이동")').click();
    await page.click(".drawer-right-toggle");
    await page.waitForSelector("#phone-right .jobs-pane");
    assert.deepEqual(await page.locator("#phone-right .right-tabs [role=tab]").allTextContents(), ["작업"], "the drawer's own tab bar");
  } finally {
    await context.close();
  }
});

test("the new-Workspace dialog returns focus to the phone drawer it was opened from", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 390, height: 844 });
  try {
    await page.click(listToggle);
    await page.click("#phone-left .left-tickets");
    await page.focus("#phone-left .title-search");
    await page.keyboard.press("ControlOrMeta+KeyK");
    await page.fill(".palette-query", "새 Workspace");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".workspace-dialog", { state: "visible" });
    assert.equal(await page.isVisible("#phone-left"), true, "the drawer stays open under the dialog");
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible(".workspace-dialog"), false);
    await page.waitForFunction(() => {
      const active = document.activeElement;
      return active instanceof HTMLElement && active.closest("#phone-left") !== null && active.checkVisibility() && active.closest("[inert]") === null;
    });
  } finally {
    await context.close();
  }
});

for (const viewport of PHONES) {
  test(`${viewport.width} wide: Report actions occupy their own row below the location path`, async () => {
    const fixture = await startConsole({
      tickets: [{ ticketId: "R1", title: "Phone report", status: "completed", updatedAt: NOW, latestReport: { state: "ready", text: "The work is ready.", receivedAt: NOW, seq: 1 } }],
      entries: { main: [], R1: [] },
    });
    const { context, page } = await openConsole(browser, `${fixture.url}#/report/R1/1`, viewport);
    try {
      await page.waitForSelector(".report-page");
      assert.deepEqual(await page.locator(".report-actions button").allTextContents(), ["Ticket 세션으로", "Main 대화로", "확인함"]);
      const path = await page.locator(".phone-item .location-path").boundingBox();
      const actions = await page.locator(".report-actions").boundingBox();
      assert.ok(path !== null && actions !== null && actions.y >= path.y + path.height, "actions are below the path");
      assert.deepEqual(await overflowing(page), []);
      await page.click('.report-actions button:has-text("Main 대화로")');
      await page.waitForSelector('.phone-item .conv[data-view="main"]');
      assert.equal(await page.isVisible('.phone-item .conv[data-view="main"]'), true);
      assert.equal(await page.isVisible("#phone-right"), false, "Main opens as a centre tab");
      assert.equal(await page.locator('.body-tabs [role="tab"][aria-selected="true"]').textContent(), "Main");
    } finally {
      await context.close();
      await fixture.close();
    }
  });
}

test("390 wide: reopening the Report the right area holds shows it in the drawer, and opens no second tab", async () => {
  const fixture = await startConsole({
    tickets: [{ ticketId: "R1", title: "Phone report", status: "completed", updatedAt: NOW, latestReport: { state: "ready", text: "The work is ready.", receivedAt: NOW, seq: 1 } }],
    entries: {
      main: [{ id: "r1", at: NOW, kind: "report", text: "report 1", report: { ticketId: "R1", seq: 1, receivedAt: NOW, state: "ready", text: "The work is ready." } }],
      R1: [],
    },
  });
  // Main in the centre and this Report's tab in the right area, as a visit that moved it into the drawer and came back to
  // Main leaves the page. The drawer starts shut, so the centre is what a person sees.
  const storage = {
    "pivot.tab-layout": JSON.stringify({
      version: 1,
      areas: { center: { tabs: ["#/main"], activeKey: "main" }, right: { tabs: ["#/report/R1/1"], activeKey: "report:R1:1" } },
      focusedArea: "center",
      rightCollapsed: false,
    }),
  };
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, { width: 390, height: 844 }, { storage });
  try {
    // Main's own card is where a person reopens it: the group starts shut, and its finished Report is the link into it.
    const reopen = async () => {
      const head = page.locator('.conv[data-view="main"] .report-group-head').first();
      if (await head.getAttribute("aria-expanded") !== "true") await head.click();
      await page.locator('.conv[data-view="main"] .report-ref').last().click();
    };
    const tabs = page.locator('.tab-label[data-view="report:R1:1"]');
    await page.waitForSelector('.conv[data-view="main"] .report-group');
    assert.equal(await page.isVisible("#phone-right"), false, "the drawer starts shut over the centre's Main");
    assert.deepEqual([await tabs.count(), await page.isVisible("#phone-right .report-page")], [1, false], "the Report is in the drawer, out of sight");
    await reopen();
    await page.waitForSelector('#phone-right .report-page[data-report-view="report:R1:1"]');
    assert.equal(await page.isVisible('#phone-right .report-page[data-report-view="report:R1:1"]'), true, "the Report shows where it lives");
    assert.equal(await page.getAttribute(".drawer-right-toggle", "aria-expanded"), "true", "its drawer opened on it");
    assert.equal(await onTop(page), "right");
    assert.equal(await tabs.count(), 1, "one tab, never a second home");
    assert.equal(await page.isVisible('.phone-item .conv[data-view="main"]'), true, "Main still waits in the centre behind the drawer");
    // Shut the drawer and ask for the same Report again: it is already the selected tab of its area, and still has to show.
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#phone-right"), false);
    await reopen();
    await page.waitForSelector('#phone-right .report-page[data-report-view="report:R1:1"]', { state: "visible" });
    assert.equal(await page.getAttribute(".drawer-right-toggle", "aria-expanded"), "true", "the drawer opens on it again");
    assert.equal(await tabs.count(), 1, "still one tab");
  } finally {
    await context.close();
    await fixture.close();
  }
});
