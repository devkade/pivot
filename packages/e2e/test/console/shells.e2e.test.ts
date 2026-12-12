// One address, two layout shells (#158): the page picks the desktop or the phone shell by the viewport's width, swaps it
// live when the width crosses the threshold, and keeps what is open, the draft, the selection and the reading position
// across the swap. The same URL opens the same item in either shell.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer, type FakeEntry } from "./page.ts";

// Enough turns that the transcript scrolls in both shells, each line saying which entry it is.
function turns(prefix: string, count: number): FakeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}.${i + 1}`,
    at: 1_000_000 + i * 1000,
    kind: i % 2 === 0 ? "user" : "assistant",
    text: `${prefix} entry ${i + 1}: ${"a sentence long enough to wrap onto a second line on a phone. ".repeat(2)}`,
  }));
}

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: Date.now() },
      { ticketId: "T2", title: "An earlier report", status: "completed", updatedAt: Date.now() - 86_400_000 },
    ],
    entries: { main: turns("main", 30), T1: turns("ticket", 40) },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const shellOf = (page: Page) => page.getAttribute("#app", "data-shell");
// The open Ticket's own transcript and composer, wherever the shell placed them (the desktop also shows Main's).
const TICKET_CONV = '.conv[data-view="ticket:T1"]';
const TICKET_INPUT = '.composer[data-view="ticket:T1"] .composer-input';

/** The key of the first row whose bottom is below the transcript's top edge: the line the person is reading. */
/** Waits for the transcript to settle on a row at or past `from`: the place is kept as a row and an offset, so a narrower
 * column can put a line or two more above it, while a page that did not keep it sits at the top. */
const readingRowAtOrPast = (page: Page, from: number, conv = TICKET_CONV) =>
  page.waitForFunction(
    ({ conv, from }) => {
      const scroller = document.querySelector(`${conv} .conv-scroller`);
      if (scroller === null) return false;
      const top = scroller.getBoundingClientRect().top;
      const row = [...document.querySelectorAll(`${conv} .conv-rows > [data-row-key]`)].find((node) => node.getBoundingClientRect().bottom > top + 1);
      return Number(row?.getAttribute("data-row-key")?.split(".")[1] ?? 0) >= from;
    },
    { conv, from },
    { timeout: 10_000 },
  );

const readingRow = (page: Page) =>
  page.evaluate((conv) => {
    const scroller = document.querySelector(`${conv} .conv-scroller`)!;
    const top = scroller.getBoundingClientRect().top;
    const row = [...document.querySelectorAll(`${conv} .conv-rows > [data-row-key]`)].find((node) => node.getBoundingClientRect().bottom > top + 1);
    return row?.getAttribute("data-row-key");
  }, TICKET_CONV);

/** What a swap must keep, read from whichever shell is mounted: the desktop names the open item on its tab, the phone in its bar. */
const kept = (page: Page) =>
  page.evaluate((selector) => {
    const input = document.querySelector<HTMLTextAreaElement>(selector)!;
    return {
      hash: location.hash,
      title: document.querySelector('.body-tabs [role="tab"][aria-selected="true"], .view-title')?.textContent,
      draft: input.value,
      selection: [input.selectionStart, input.selectionEnd],
      focused: document.activeElement === input,
    };
  }, TICKET_INPUT);

test("the same URL opens the same Ticket in the desktop shell and in the phone shell", async () => {
  for (const [viewport, shell] of [
    [DESKTOP, "desktop"],
    [PHONE, "phone"],
  ] as const) {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      assert.equal(await shellOf(page), shell);
      await page.waitForSelector(`${TICKET_CONV} >> text=ticket entry 40`);
      assert.equal((await kept(page)).title, "T-1 · Fix the build", `${shell}: the Ticket is what is open`);
      assert.equal(await page.textContent(`.composer[data-view="ticket:T1"] .composer-label`), "이 Ticket의 Executor에게", `${shell}: the composer writes to that Ticket`);
      assert.equal(new URL(page.url()).hash, "#/ticket/T1");
    } finally {
      await context.close();
    }
  }
});

test("crossing the width threshold swaps the shell and keeps the open item, the draft, the selection and the reading position", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  try {
    await page.waitForSelector(`${TICKET_CONV} >> text=ticket entry 40`);
    await page.fill(TICKET_INPUT, "half a thought about the build");
    await page.evaluate((selector) => document.querySelector<HTMLTextAreaElement>(selector)!.setSelectionRange(5, 11), TICKET_INPUT);
    // Read from the middle of the transcript, not its end, so keeping the place is not the same as scrolling down.
    await page.evaluate((conv) => {
      const scroller = document.querySelector(`${conv} .conv-scroller`)!;
      const row = document.querySelector(`${conv} .conv-rows > [data-row-key="ticket.30"]`)!;
      scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }, TICKET_CONV);
    const before = await kept(page);
    assert.deepEqual(before, { hash: "#/ticket/T1", title: "T-1 · Fix the build", draft: "half a thought about the build", selection: [5, 11], focused: true });
    assert.equal(await readingRow(page), "ticket.30");
    // A person's scroll is seen by the page before they resize the window: let its event land, as a frame does.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    await page.setViewportSize(PHONE);
    await page.waitForSelector('#app[data-shell="phone"]');
    assert.equal(await page.locator(".frame").count(), 1, "one shell at a time");
    assert.deepEqual(await kept(page), before, "the phone shell shows what the desktop showed");
    await readingRowAtOrPast(page, 26);

    await page.setViewportSize(DESKTOP);
    await page.waitForSelector('#app[data-shell="desktop"]');
    assert.deepEqual(await kept(page), before, "and back again");
    await readingRowAtOrPast(page, 26);
    await page.click(".left-tickets");
    assert.equal(await page.textContent('.nav-item[aria-current="page"] .nav-title'), "Fix the build", "the list still marks the open Ticket");
  } finally {
    await context.close();
  }
});

test("a picker left open across a shell swap still closes on a click outside it", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  try {
    await page.waitForSelector(".conv-rows >> text=ticket entry 40");
    await page.click(".composer .model-toggle");
    await page.waitForSelector(".composer .model-picker", { state: "visible" });
    await page.setViewportSize(PHONE);
    await page.waitForSelector('#app[data-shell="phone"]');
    await page.waitForSelector(".composer .model-picker", { state: "visible" });
    await page.click(".conv-rows >> text=ticket entry 40");
    await page.waitForSelector(".composer .model-picker", { state: "hidden" });
    assert.equal(await page.getAttribute(".composer .model-toggle", "aria-expanded"), "false");
  } finally {
    await context.close();
  }
});

test("a message still sending when the shell swaps leaves the new shell's composer once it is sent, and goes out once", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  try {
    // The server holds the delivery until the shell has swapped, as a slow one would.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/deliver", async (route) => {
      await held;
      await route.continue();
    });
    await page.waitForSelector(".conv-rows >> text=ticket entry 40");
    const before = server.sent.length;
    // The desktop shows Main's composer too: every step names the Ticket's.
    await page.fill(TICKET_INPUT, "run the tests");
    const request = page.waitForRequest("**/api/deliver");
    await page.press(TICKET_INPUT, "Enter");
    await request;
    await page.setViewportSize(PHONE);
    await page.waitForSelector('#app[data-shell="phone"]');
    assert.equal(await page.inputValue(TICKET_INPUT), "run the tests", "still sending: the new composer shows the draft");
    const answered = page.waitForResponse("**/api/deliver");
    release();
    await answered;
    await page.waitForFunction((selector) => document.querySelector<HTMLTextAreaElement>(selector)?.value === "", TICKET_INPUT);
    await page.press(TICKET_INPUT, "Enter");
    assert.equal(server.sent.length - before, 1, "the sent text cannot go out a second time");
  } finally {
    await context.close();
  }
});

test("an answer that carries its usage draws the usage line from the history, from a live update and after a shell swap", async () => {
  // An assistant line as the core writes it (core/src/entries.ts): the model, the level and the turn's usage.
  const answer = (id: string, thinkingLevel: string, input: number): FakeEntry => ({
    id,
    at: 2_000_000,
    kind: "assistant",
    text: `answer ${id}`,
    model: "test/model",
    thinkingLevel,
    usage: { input, output: 300, cacheRead: 800, cacheWrite: 0, totalTokens: input + 1100, cost: 0.0123 },
  });
  const costly = await startConsole({
    tickets: [{ ticketId: "T1", title: "Fix the build", status: "working", updatedAt: Date.now() }],
    entries: { main: [], T1: [{ id: "u1", at: 1_000_000, kind: "user", text: "how much?" }, answer("a1", "low", 1200)] },
  });
  try {
    const { context, page } = await openConsole(browser, `${costly.url}#/ticket/T1`, DESKTOP);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const usage = '.center-composer:has(> .composer[data-view="ticket:T1"]) > .usage';
    const titled = (text: string) => page.waitForFunction(([selector, want]) => document.querySelector(selector!)?.getAttribute("title")?.includes(want!) === true, [usage, text]);
    try {
      await page.waitForSelector(`${usage}:visible`);
      await titled("사고 수준 낮음");
      assert.match((await page.textContent(usage)) ?? "", /적중률/);

      costly.push("T1", [answer("a2", "high", 5000)]);
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=answer a2');
      await titled("사고 수준 높음");
      await titled("입력 5,000");

      await page.setViewportSize(PHONE);
      await page.waitForSelector('#app[data-shell="phone"]');
      await page.waitForSelector(`${usage}:visible`);
      await titled("사고 수준 높음");
      assert.deepEqual(errors, [], "no script error drawing the usage line");
    } finally {
      await context.close();
    }
  } finally {
    await costly.close();
  }
});

test("a Ticket search typed on the desktop survives in the phone's left drawer", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  try {
    await page.click(".left-tickets");
    await page.fill(".title-search", "no Ticket is called this");
    await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")', { state: "detached" });
    await page.setViewportSize(PHONE);
    await page.waitForSelector('#app[data-shell="phone"]');
    await page.click(".drawer-left-toggle");
    assert.equal(await page.inputValue("#phone-left .title-search"), "no Ticket is called this", "the filter is in sight");
    await page.fill("#phone-left .title-search", "");
    await page.waitForSelector('#phone-left .nav-item:has-text("Fix the build")');
    assert.ok(await page.isVisible('#phone-left .lnav'));
  } finally {
    await context.close();
  }
});

test("an item picked in the phone shell is what the desktop shell opens after a resize", async () => {
  const { context, page } = await openConsole(browser, server.url, PHONE);
  try {
    assert.equal(new URL(page.url()).hash, "#/main");
    assert.equal(await page.isVisible('.phone-item .conv[data-view="main"]'), true, "a fresh console starts on Main, in the centre");
    await page.click(".drawer-left-toggle");
    await page.click("#phone-left .left-tickets");
    await page.click('.nav-item:has-text("Fix the build")');
    await page.waitForSelector(`${TICKET_CONV} >> text=ticket entry 40`);
    assert.equal(new URL(page.url()).hash, "#/ticket/T1");
    await page.setViewportSize(DESKTOP);
    await page.waitForSelector('#app[data-shell="desktop"]');
    assert.equal((await kept(page)).title, "T-1 · Fix the build");
    await page.waitForSelector(`${TICKET_CONV} >> text=ticket entry 40`);
  } finally {
    await context.close();
  }
});
