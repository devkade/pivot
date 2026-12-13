import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { updateOff } from "@pivot/host";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  const now = Date.now();
  server = await startConsole({
    images: true,
    update: { ...updateOff(), kind: "checkout", branch: "dev", behind: 1, fetchedAt: now },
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

test("a manual reload keeps this tab's workspace when a second tab saved its own", async () => {
  const { page, context } = await openConsole(browser, `${server.url}#/main`, PHONE);
  try {
    const other = await context.newPage();
    await other.goto(`${server.url}#/ticket/T1`);
    await other.locator('.composer[data-view="ticket:T1"]').waitFor();
    await page.reload();
    await field(page).waitFor();
    assert.equal(await page.locator('.tabbar [data-view="ticket:T1"]').count(), 0);
    assert.equal(await other.locator('.composer[data-view="ticket:T1"]').count(), 1);
  } finally {
    await context.close();
  }
});

test("a confirmed update waits for the picture and its send, then reloads without replay", async () => {
  const { page, context } = await openConsole(browser, `${server.url}#/main`, PHONE);
  const release = Promise.withResolvers<void>();
  try {
    await field(page).fill("see this");
    const data = await field(page).evaluate(async (node) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 300;
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done));
      if (!blob) throw new Error("no PNG");
      const clipboard = new DataTransfer();
      clipboard.items.add(new File([blob], "shot.png", { type: "image/png" }));
      node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
      return canvas.toDataURL().split(",")[1];
    });
    await page.locator(".composer-attachment").waitFor();
    await page.route("**/app.js", (route) => route.fulfill({ headers: { etag: '"next"' }, body: "" }));
    for (let i = 0; i < 2; i++) {
      const read = page.waitForResponse("**/app.js");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await (await read).finished();
    }
    assert.equal(await page.locator(".composer-attachment").count(), 1);
    const before = server.sent.length;
    const sending = page.waitForRequest("**/api/say");
    await page.route("**/api/say", async (route) => {
      await release.promise;
      await route.continue();
    });
    await page.locator(".composer-send").click();
    await sending;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    release.resolve();
    await page.locator(".composer-attachment").waitFor({ state: "detached" });
    const pending = page.locator(".pending-row");
    await pending.waitFor();
    const confirmed = page.waitForResponse("**/app.js");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await (await confirmed).finished();
    await pending.locator(".pending-cancel").waitFor();
    server.push("main", [{ id: "placed", at: Date.now(), kind: "user", text: "see this [Image #1]" }]);
    await pending.waitFor({ state: "detached" });
    const loaded = page.waitForEvent("load");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await loaded;
    assert.equal(await field(page).inputValue(), "");
    const sent = server.sent.slice(before).filter((call) => call.route === "say");
    assert.equal(sent.length, 1);
    assert.deepEqual((sent[0].body as { images: { data: string }[] }).images.map((image) => image.data), [data]);
  } finally {
    release.resolve();
    await context.close();
  }
});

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
      await transcript.evaluate((node) => new Promise<void>((resolve) => {
        node.addEventListener("scroll", () => resolve(), { once: true });
        node.scrollTop = 100;
      }));
      await page.locator(".update-summary").click();
      await page.locator("details.update[open] .update-popover").waitFor();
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
      await page.locator("details.update[open] .update-popover").waitFor();
      assert.equal(await other.locator("details.update[open]").count(), 0);
      assert.equal(await page.locator('.tabbar [data-view="ticket:T1"]').count(), 0);
      assert.equal(await other.evaluate(() => sessionStorage.getItem("pivot.draft.main")), "another draft");
      assert.equal(await page.evaluate(() => history.state.resume), undefined);
    } finally {
      await context.close();
    }
  });
}
