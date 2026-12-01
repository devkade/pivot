// The composer and an input method (#145): the Enter that commits a Korean, Japanese or Chinese syllable arrives while
// the composition is still open (`isComposing`, or `keyCode` 229 in Safari) and must not send; the next Enter sends the
// whole text once.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

const INPUT = '.composer[data-view="main"] .composer-input';

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({ tickets: [], entries: { main: [{ id: "m1", at: Date.now(), kind: "user", text: "hello" }] } });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

test("the Enter that ends a composition does not send; the next Enter sends the text once", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.fill(INPUT, "안녕");
    // A composing Enter, as Chrome reports it and as Safari does; each is cancelable, so a send would also stop it.
    const kept = await page.locator(INPUT).evaluate((input) =>
      [{ isComposing: true }, { keyCode: 229 }].map((init) => {
        const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
        input.dispatchEvent(event);
        return { keyCode: event.keyCode, defaultPrevented: event.defaultPrevented };
      }),
    );
    assert.deepEqual(kept, [{ keyCode: 0, defaultPrevented: false }, { keyCode: 229, defaultPrevented: false }], "neither composing Enter is taken");
    assert.equal(await page.inputValue(INPUT), "안녕", "the text stays in the composer");
    await page.focus(INPUT);
    await page.keyboard.press("Enter");
    await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLTextAreaElement).value === "", INPUT);
    assert.deepEqual(server.sent.map((each) => (each.body as { text: string }).text), ["안녕"], "sent once, whole");
  } finally {
    await context.close();
  }
});
