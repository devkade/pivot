// A phone surface opened over the page takes part in Back and gives way to a downward pull: the drawer and the sheet
// close on either, the page behind them stays where it was, and a close the page made itself costs no second press.
// Checked in Chrome at 390 wide, with the desktop's sheet still a centred dialog.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

const PHONE = { width: 390, height: 844 } as const;
const NOW = Date.now();

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW },
      { ticketId: "T2", title: "Write the notes", status: "working", updatedAt: NOW - 1_000 },
    ],
    entries: {
      main: [{ id: "m1", at: NOW, kind: "user", text: "main entry 1" }],
      T1: [{ id: "b1", at: NOW, kind: "user", text: "build entry 1" }],
      T2: [{ id: "n1", at: NOW, kind: "user", text: "notes entry 1" }],
    },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const hashOf = (page: Page) => new URL(page.url()).hash;

/** The browser's Back: the traversal a person's Back button makes, whether it lands on a view or on an overlay. */
async function back(page: Page): Promise<void> {
  await page.evaluate(() => history.back());
}

/** A downward pull on `grip` by `dy` px, over `ms` of real time, as a finger or a dragged pointer makes it. */
async function pull(page: Page, grip: string, dy: number, ms = 0): Promise<void> {
  const box = await page.locator(grip).boundingBox();
  assert.ok(box !== null, `${grip} has a box to pull`);
  const x = box.x + box.width / 2;
  const from = box.y + box.height / 2;
  // From a place with nothing to grab, so the stroke starts where the grip is now and not where the last one ended.
  await page.mouse.move(x, 5);
  await page.mouse.move(x, from);
  await page.mouse.down();
  await page.mouse.move(x, from + dy, { steps: 8 });
  if (ms > 0) await page.waitForTimeout(ms);
  await page.mouse.up();
}

const drawerShown = (page: Page, side: "left" | "right") => page.isVisible(`#phone-${side}`);

test("Back closes the phone's drawer and leaves the view it was opened over", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE);
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=build entry 1');
    for (const side of ["right", "left"] as const) {
      await page.click(`.drawer-${side}-toggle`);
      assert.equal(await drawerShown(page, side), true);
      await back(page);
      await page.waitForSelector(`#phone-${side}`, { state: "hidden" });
      assert.equal(await drawerShown(page, side), false, `${side}: Back closed the drawer`);
      assert.equal(hashOf(page), "#/ticket/T1", `${side}: and the page stayed on its view`);
      assert.equal(await page.locator(".phone-item").evaluate((node) => (node as HTMLElement).inert), false, `${side}: the view takes a tap again`);
    }
  } finally {
    await context.close();
  }
});

test("a short slow pull on the drawer's grip lands it back where it was", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE);
  try {
    await page.click(".drawer-right-toggle");
    await pull(page, "#phone-right .grip", 40, 140);
    assert.equal(await drawerShown(page, "right"), true, "a short slow pull is not a dismissal");
    assert.equal(await page.locator("#phone-right").evaluate((node) => (node as HTMLElement).style.transform), "", "and the drawer is back at rest");
  } finally {
    await context.close();
  }
});

test("a drawer pulled past 30% of its height closes and leaves the view it was opened over", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE);
  try {
    await page.click(".drawer-right-toggle");
    const height = (await page.locator("#phone-right").boundingBox())!.height;
    await pull(page, "#phone-right .grip", Math.round(height * 0.4));
    await page.waitForSelector("#phone-right", { state: "hidden" });
    assert.equal(await drawerShown(page, "right"), false, "a pull past 30% of the height closes it");
    assert.equal(hashOf(page), "#/ticket/T1", "and the page stayed on its view");
  } finally {
    await context.close();
  }
});

test("a drawer closed by the scrim leaves no extra press: one Back returns to the view before", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
  try {
    await page.click(".drawer-left-toggle");
    await page.click("#phone-left .left-tickets");
    await page.click('#phone-left .nav-item:has-text("Fix the build")');
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=build entry 1');
    assert.equal(hashOf(page), "#/ticket/T1");
    await page.click(".drawer-right-toggle");
    // The scrim's own close takes the drawer's history entry back out with a traversal the page hears.
    const settled = page.evaluate(() => new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true })));
    await page.locator(".scrim").click({ position: { x: 5, y: 200 } });
    assert.equal(await drawerShown(page, "right"), false, "the scrim closed it");
    await settled;
    await back(page);
    await page.waitForFunction(() => location.hash === "#/main");
    assert.equal(hashOf(page), "#/main", "one press went back in the views, not through the drawer's entry");
  } finally {
    await context.close();
  }
});

test("the sheet is a bottom sheet on the phone: Back closes it, and so does a pull on its grip", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE);
  try {
    await page.keyboard.press("Control+Shift+Slash");
    await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
    const panel = (await page.locator(".shortcuts-sheet").boundingBox())!;
    assert.equal(Math.round(panel.width), PHONE.width, "a phone's sheet is the screen's width");
    assert.ok(Math.abs(panel.y + panel.height - PHONE.height) <= 2, `it sits on the bottom edge: ${panel.y + panel.height}`);
    await back(page);
    await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
    assert.equal(hashOf(page), "#/ticket/T1");
    await page.keyboard.press("Control+Shift+Slash");
    await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
    await pull(page, ".shortcuts-sheet .grip", Math.round(panel.height * 0.4));
    await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
  } finally {
    await context.close();
  }
});

test("on the desktop the sheet keeps its centred dialog, and Back closes it there too", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  try {
    await page.keyboard.press("Control+Shift+Slash");
    await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
    const panel = (await page.locator(".shortcuts-sheet").boundingBox())!;
    assert.ok(panel.width <= 576, `a desktop dialog keeps its width: ${panel.width}`);
    assert.equal(await page.locator(".shortcuts-sheet .grip").count(), 0, "no pull on a mouse-sized dialog");
    await back(page);
    await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
  } finally {
    await context.close();
  }
});

test("a Ticket opened from the drawer still costs one Back, and no stray entry sends the page away", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
  try {
    await page.click(".drawer-left-toggle");
    await page.click("#phone-left .left-tickets");
    await page.click('#phone-left .nav-item:has-text("Fix the build")');
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=build entry 1');
    await back(page);
    await page.waitForFunction(() => location.hash === "#/main");
    assert.equal(hashOf(page), "#/main", "one press returns to the view before the drawer's own view");
    // The drawer's entry is the Ticket's own now, not a copy of the view behind it: Forward finds the Ticket, where a
    // stacked entry would have found a second Main and cost a press that showed nothing.
    await page.evaluate(() => history.forward());
    await page.waitForFunction(() => location.hash === "#/ticket/T1");
    assert.equal(hashOf(page), "#/ticket/T1");
  } finally {
    await context.close();
  }
});

test("with the drawer and the sheet both open, Back closes them one at a time", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE);
  try {
    await page.click(".drawer-right-toggle");
    await page.keyboard.press("Control+Shift+Slash");
    await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
    await back(page);
    await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
    assert.equal(await page.isVisible("#phone-right"), true, "the drawer under the sheet stays open, as Escape leaves it");
    await back(page);
    await page.waitForSelector("#phone-right", { state: "hidden" });
    assert.equal(hashOf(page), "#/ticket/T1", "and the views behind both are where they were");
  } finally {
    await context.close();
  }
});

test("a reload with the sheet open does not spend the first Back", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
  try {
    await page.click(".drawer-left-toggle");
    await page.click("#phone-left .left-tickets");
    await page.click('#phone-left .nav-item:has-text("Fix the build")');
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=build entry 1');
    await page.keyboard.press("Control+Shift+Slash");
    await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
    await page.reload();
    await page.waitForSelector("#app[data-shell] .conv-rows", { state: "attached" });
    assert.equal(await page.isVisible(".shortcuts-sheet"), false, "a reload opens the page with nothing over it");
    await back(page);
    await page.waitForFunction(() => location.hash === "#/main");
    assert.equal(hashOf(page), "#/main", "the first press after a reload goes back in the views");
  } finally {
    await context.close();
  }
});

test("focus goes back to what opened the sheet, and a phone's sheet keeps the keyboard down", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
  try {
    const focused = () =>
      page.evaluate(() => {
        const active = document.activeElement;
        return active === null ? "none" : active.classList.contains("shortcuts-sheet") ? "sheet" : active.classList.contains("drawer-left-toggle") ? "opener" : `${active.localName}.${[...active.classList].join(".")}`;
      });
    await page.focus(".drawer-left-toggle");
    await page.keyboard.press("Control+Shift+Slash");
    await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
    assert.equal(await focused(), "sheet", "a phone focuses the sheet, not the field that would open the keyboard");
    await back(page);
    await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
    assert.equal(await focused(), "opener", "and closing it hands focus back to what had it before");
  } finally {
    await context.close();
  }
});

test("a drawer spends none of the page's own forward run", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
  const forward = () => page.locator('.phone-item [aria-label="앞으로"]');
  try {
    await page.click(".drawer-left-toggle");
    await page.click("#phone-left .left-tickets");
    await page.click('#phone-left .nav-item:has-text("Fix the build")');
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=build entry 1');
    assert.equal(await forward().isDisabled(), true, "the view just opened is the end of the page's run");
    await page.click(".drawer-right-toggle");
    assert.equal(await forward().isDisabled(), true, "an overlay's entry is not a view to go forward to");
    const settled = page.evaluate(() => new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true })));
    await page.locator(".scrim").click({ position: { x: 5, y: 200 } });
    await settled;
    assert.equal(await forward().isDisabled(), true, "and closing it leaves nothing of the page's ahead");
  } finally {
    await context.close();
  }
});

test("a picker opened inside the drawer does not take the drawer's place in the history", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE);
  try {
    await page.click(".drawer-right-toggle");
    await page.waitForSelector("#phone-right", { state: "visible" });
    // Main's own composer sits in the drawer, and its model picker is a popover over it: a surface no Back closes.
    await page.locator("#phone-right .model-toggle").click();
    await page.waitForSelector("#phone-right .agent-popover:not([hidden])", { state: "visible" });
    await back(page);
    await page.waitForTimeout(250);
    assert.equal(await page.isVisible("#phone-right .agent-popover:not([hidden])"), false, "Back dismissed the popover, as Escape does");
    assert.equal(await page.isVisible("#phone-right"), true, "and left the drawer where it was");
    await back(page);
    await page.waitForSelector("#phone-right", { state: "hidden" });
    assert.equal(hashOf(page), "#/ticket/T1", "the second press closed the drawer and the view behind it is unchanged");
  } finally {
    await context.close();
  }
});
