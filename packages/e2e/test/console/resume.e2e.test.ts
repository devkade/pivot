import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  const now = Date.now();
  server = await startConsole({
    tickets: [{ ticketId: "T1", title: "First ticket", status: "working", updatedAt: now }],
    entries: { main: Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, at: now + i, kind: "user" as const, text: `entry ${i}` })), T1: [] },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const field = (page: Page) => page.locator('.composer[data-view="main"] .composer-input');

for (const viewport of [{ width: 1440, height: 900 }, PHONE]) {
  test(`an update returns to this tab's selection and reading place at ${viewport.width}px`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    try {
      const other = await context.newPage();
      await other.goto(`${server.url}#/main`);
      await field(other).fill("another draft");
      await other.goto(`${server.url}#/ticket/T1`);
      await other.locator('.composer[data-view="ticket:T1"]').waitFor();
      await field(page).fill("first draft");
      await field(page).evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 5));
      const transcript = page.locator('.conv[data-view="main"] .conv-scroller');
      await page.waitForFunction(() => (document.querySelector(".conv-scroller")?.scrollTop ?? 0) > 200);
      await transcript.evaluate((node) => { node.scrollTop = 100; });
      await page.route("**/app.js", (route) => route.fulfill({ headers: { etag: '"new-build"' }, body: "" }));
      const loaded = page.waitForEvent("load");
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("focus"));
      });
      await loaded;
      assert.equal(await field(page).inputValue(), "first draft");
      assert.deepEqual(await field(page).evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]), [2, 5]);
      await page.waitForFunction(() => Math.abs((document.querySelector(".conv-scroller")?.scrollTop ?? 0) - 100) < 2);
      assert.equal(await page.locator('.tabbar [data-view="ticket:T1"]').count(), 0);
      assert.equal(await other.evaluate(() => sessionStorage.getItem("pivot.draft.main")), "another draft");
      assert.equal(await page.evaluate(() => history.state.resume), undefined);
    } finally {
      await context.close();
    }
  });
}
