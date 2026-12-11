// What the page's own state does once mounted, which a pure view test cannot show: the output button of a real tool card,
// and the settings page's Models section refusing a read.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

const NOW = Date.now();
const BIG = "x".repeat(12_352);

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW }],
    entries: {
      main: [
        { id: "m1", at: NOW, kind: "tool_call", tool: "bash", callId: "c1", args: JSON.stringify({ command: "cat big" }) },
        { id: "m2", at: NOW, kind: "tool_result", tool: "bash", callId: "c1", text: BIG },
      ],
      T1: [],
    },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

test("a 12 kB output's button expands the card it sits in, and is gone afterwards", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.click(".steps-head");
    await page.click(".tool .tool-head");
    assert.equal((await page.textContent(".tool .tool-section:has(.show-all) pre"))?.length, 2_000, "the head of the body");
    await page.click(".tool .show-all");
    await page.waitForSelector(".tool .show-all", { state: "detached" });
    assert.equal((await page.textContent(".tool .tool-section:has-text('출력') pre"))?.length, 12_352, "the whole body");
  } finally {
    await context.close();
  }
});

test("the Models section shows the host's reason when its read is refused", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  // What this assertion cannot see by itself: whether Settings opened at all, whether the read went out, and what came
  // back. A failure is kept with that evidence, so the next one names the stage instead of only timing out (#463).
  const seen: string[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith("/api/models") && !url.pathname.startsWith("/api/agents")) return;
    seen.push(`${response.status()} ${url.pathname}${url.search}`);
  });
  try {
    await page.route(/\/api\/models$/, (route) => route.fulfill({ status: 400, contentType: "application/json", body: '{"error":"invalid_input","message":"conversation must be main or a Ticket id"}' }));
    await page.keyboard.press("Control+Comma");
    try {
      await page.waitForSelector(".settings-page .settings-section .ext-error >> text=conversation must be main or a Ticket id");
    } catch (error) {
      const drawn = await page.evaluate(() => ({
        settings: document.querySelector(".settings-page") !== null,
        models: document.querySelector("#settings-models")?.parentElement?.textContent?.slice(0, 400) ?? null,
        focused: document.activeElement?.tagName ?? null,
      }));
      throw new Error(`the refusal reason did not show: ${JSON.stringify({ ...drawn, seen })}`, { cause: error });
    }
  } finally {
    await context.close();
  }
});

test("the page answers its shortcut keys from the first frame it draws", async () => {
  // The moment the shell is in the document is the first moment a person can press a key on it. A listener attached after
  // paint leaves a window in which the key is lost, which is what an intermittent failure of the shortcut tests looked
  // like under load (#463). The key is pressed from the mutation that first draws the shell, in the same task, so only a
  // listener that already exists can hear it.
  const context = await browser.newContext({ viewport: DESKTOP });
  const page = await context.newPage();
  try {
    await page.addInitScript(() => {
      // One press, on the first mutation that shows the shell, and then nothing: a second press after the listener was
      // attached would let a listener attached after paint pass this test too.
      const observer = new MutationObserver(() => {
        if (document.querySelector("#app[data-shell] .conv-rows") === null) return;
        observer.disconnect();
        document.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", ctrlKey: true, bubbles: true }));
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${server.url}#/main`);
    await page.waitForSelector(".settings-page");
  } finally {
    await context.close();
  }
});
