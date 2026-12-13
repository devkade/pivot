// What a screen reader gets (#150), in Chrome: every button that shows only a glyph (or nothing) has a name, in both
// shells with settings open and a Ticket open; the page's one live region (#160) says a finished answer once, when the
// stream brings it, and Main's answers are counted on Main's own rows instead of being drawn as a popup over the page.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, MAIN_IN_RIGHT, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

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
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, name === "phone" ? { storage: MAIN_IN_RIGHT } : {});
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=run it');
      assert.deepEqual(await unnamed(page), [], "a Ticket open");
      // The settings page adds its own buttons and selects.
      await page.keyboard.press("Control+Comma");
      await page.waitForSelector(".settings-page .settings-back", { state: "visible" });
      assert.deepEqual(await unnamed(page), [], "settings open");
    } finally {
      await context.close();
    }
  });
}

test("the live region says the answers the stream brings, all of one batch at once, and not the answers already on the page", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector(".statusbar .conn[data-state=live]");
    assert.equal(await page.textContent(".status-line"), "", "an answer read with the history is not news");
    assert.equal(await page.getAttribute(".status-line", "role"), "status", "a polite live region");
    assert.equal(await page.locator(".lnav-count").count(), 0, "nothing waits on Main's row");
    server.push("main", [{ id: "m2", at: Date.now(), kind: "assistant", text: "The build passes now.\nDetails below." }]);
    await page.waitForFunction(() => document.querySelector(".status-line")?.textContent === "Main 답변: The build passes now.");
    assert.equal(await page.locator(".status-line .toast-text").count(), 0, "Main's answer is read out, never drawn as a popup");
    assert.equal(await page.locator(".lnav-count").count(), 0, "Main's column is in sight, so nothing waits to be read");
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

test("a local confirmation still fades as a toast: it is the page's own news, not Main's", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector(".statusbar .conn[data-state=live]");
    // A copy of the last answer is the page's own confirmation, with nowhere else to say it.
    await page.waitForSelector('.composer[data-view="main"] .composer-input');
    await page.fill('.composer[data-view="main"] .composer-input', "/copy");
    await page.press('.composer[data-view="main"] .composer-input', "Enter");
    await page.waitForFunction(() => document.querySelector(".status-line .toast-text")?.textContent === "마지막 답을 복사했습니다");
  } finally {
    await context.close();
  }
});

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  if (name === "phone") test("phone drawers covering centre Main count the answer until Main is revealed", async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
    try {
      await page.waitForSelector('.conv[data-view="main"]');
      for (const side of ["left", "right"]) {
        await page.click(`.drawer-${side}-toggle`);
        await page.waitForSelector(`#phone-${side}`);
        server.push("main", [{ id: side, at: Date.now(), kind: "assistant", text: side }]);
        const badge = page.locator(".drawer-right-toggle .lnav-count");
        await badge.waitFor({ timeout: 4000 });
        assert.equal(await badge.textContent(), "1");
        await page.keyboard.press("Escape");
        await badge.waitFor({ state: "detached" });
        assert.equal(await page.locator(".phone-item").getAttribute("inert"), null);
      }
    } finally {
      await context.close();
    }
  });

  test(`${name}: an answer that arrives while Main is out of sight counts on Main's own rows, and opening Main clears it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, name === "phone" ? { storage: MAIN_IN_RIGHT } : {});
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=run it');
      // Both shells start with Main in the centre, so Main is looked at. The desktop folds the area away and closes
      // Main's own tab to put it out of sight; the phone keeps its drawer shut.
      if (name === "desktop") {
        await page.click('[aria-label="Main 닫기"]');
        await page.waitForFunction(() => document.querySelector('.conv[data-view="main"]') === null || !document.querySelector('.conv[data-view="main"]')!.checkVisibility());
      }
      const count = name === "phone" ? ".drawer-right-toggle .lnav-count" : ".lnav-count";
      const open = name === "phone" ? ".drawer-right-toggle" : ".lnav";
      server.push("main", [{ id: "m5", at: Date.now(), kind: "assistant", text: "An answer nobody has looked at." }]);
      await page.waitForFunction((selector) => document.querySelector(selector)?.textContent === "1", count);
      assert.equal(await page.locator(".status-line .toast-text").count(), 0, "no popup over the page either way");
      assert.match((await page.getAttribute(count, "title")) ?? "", /읽지 않은 Main 답변 1개/, "the count says what it is");
      server.push("main", [{ id: "m6", at: Date.now(), kind: "assistant", text: "And a second one." }]);
      await page.waitForFunction((selector) => document.querySelector(selector)?.textContent === "2", count);
      // The phone reaches Main from its left drawer too: the same row counts there.
      if (name === "phone") {
        await page.click(".drawer-left-toggle");
        await page.waitForFunction(() => document.querySelector("#phone-left .lnav-count")?.textContent === "2");
        await page.keyboard.press("Escape");
        await page.waitForSelector("#phone-left", { state: "hidden" });
      }
      await page.click(open);
      await page.waitForFunction((selector) => document.querySelector(selector) === null, count);
      assert.ok(await page.isVisible('.conv[data-view="main"]'), "Main is in front now");
    } finally {
      await context.close();
    }
  });
}
