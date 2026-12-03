// What a screen reader gets (#150), in Chrome: every button that shows only a glyph (or nothing) has a name, in both
// shells with the panel open and a Ticket open; and the page's one status line (#160) says a finished answer once,
// when the stream brings it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

const NOW = Date.now();

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW }],
    entries: { main: [{ id: "m1", at: NOW - 1000, kind: "assistant", text: "an earlier answer" }], T1: [{ id: "t1", at: NOW, kind: "user", text: "run it" }] },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// Buttons drawn on the page whose text holds no letter or digit, without a name of their own.
const unnamed = (page: Page) =>
  page.$$eval("button", (buttons) =>
    buttons
      .filter((button) => button.getClientRects().length > 0 && !/[\p{L}\p{N}]/u.test(button.textContent ?? "") && !(button.getAttribute("aria-label") ?? "").trim())
      .map((button) => `${button.className}: "${button.textContent}"`),
  );

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: every button that shows only a glyph has a name`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=run it');
      assert.deepEqual(await unnamed(page), [], "a Ticket open");
      // The panel, opened from its toggle, adds its own buttons.
      await page.click(name === "desktop" ? ".toggle-panel" : ".panel-toggle:visible");
      await page.waitForSelector(".panel-close", { state: "visible" });
      assert.deepEqual(await unnamed(page), [], "the panel open");
    } finally {
      await context.close();
    }
  });
}

test("the status line says the answers the stream brings, all of one batch at once, and not the answers already on the page", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector(".statusbar .conn[data-state=live]");
    assert.equal(await page.textContent(".status-line"), "", "an answer read with the history is not news");
    assert.equal(await page.getAttribute(".status-line", "role"), "status", "a polite live region");
    server.push("main", [{ id: "m2", at: Date.now(), kind: "assistant", text: "The build passes now.\nDetails below." }]);
    await page.waitForFunction(() => document.querySelector(".status-line")?.textContent === "Main 답변: The build passes now.");
    // Two answers in one event: the region keeps both, not only the last.
    server.push("main", [
      { id: "m3", at: Date.now(), kind: "assistant", text: "First answer." },
      { id: "m4", at: Date.now() + 1, kind: "assistant", text: "Second answer." },
    ]);
    await page.waitForFunction(() => document.querySelector(".status-line")?.textContent === "Main 답변 2개: First answer. \u00b7 Second answer.");
  } finally {
    await context.close();
  }
});
