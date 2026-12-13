// The Settings page's Input section, in a real browser: the mode a person picks is the one the page sends, and the row
// redraws from the host's answer rather than from the click.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DESKTOP, PHONE, launchBrowser, openConsole, startConsole } from "./page.ts";

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`Input: the default mode is written back from Settings at ${name} width`, async () => {
    const server = await startConsole({ tickets: [], entries: { main: [] } });
    const browser = await launchBrowser();
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    const sent: unknown[] = [];
    const seen: string[] = [];
    page.on("pageerror", (error) => seen.push(`pageerror: ${error.message}`));
    page.on("response", (response) => {
      if (/\/api\/input$/.test(response.url())) seen.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    let mode = "queue";
    const row = () => ({ mode, source: "settings", path: "config.json", inEffect: true });
    try {
      await page.route(/\/api\/input$/, async (route) => {
        if (route.request().method() === "GET") return route.fulfill({ json: { input: row() } });
        const body = route.request().postDataJSON() as { mode: string };
        sent.push(body);
        mode = body.mode;
        await route.fulfill({ json: { row: row(), applied: "live" } });
      });
      await page.keyboard.press("Control+Comma");
      const selector = 'select[aria-label="입력 기본 방식"]';
      try {
        await page.waitForSelector(selector);
      } catch (cause) {
        const drawn = await page.evaluate(() => ({ shell: document.querySelector("#app")?.getAttribute("data-shell"), settings: document.querySelector(".settings-page")?.textContent, selects: Array.from(document.querySelectorAll("select")).map((select) => select.getAttribute("aria-label")) })).catch((error: unknown) => ({ diagnosticError: String(error) }));
        throw new Error(`Input selector did not appear: ${JSON.stringify({ seen, drawn })}`, { cause });
      }
      assert.equal(await page.inputValue(selector), "queue");
      assert.deepEqual(await page.locator(`${selector} option`).evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)), ["queue", "steer"]);
      assert.match((await page.textContent(".input-mode")) ?? "", /대기/);
      await page.selectOption(selector, "steer");
      await page.waitForFunction(() => document.querySelector(".ext-note")?.textContent?.includes("저장했습니다"));
      // The control follows the host's answer, so it is the answer and not the click that has to arrive here.
      await page.waitForFunction((value) => (document.querySelector('select[aria-label="입력 기본 방식"]') as HTMLSelectElement | null)?.value === value, "steer");
      assert.equal(await page.inputValue(selector), "steer");
      assert.match((await page.textContent(".input-mode")) ?? "", /끼어들기/, "the row redraws from the host's answer");
      assert.deepEqual(sent, [{ mode: "steer" }]);
      assert.equal(await page.locator(".settings-page").evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    } finally {
      await context.close();
      await browser.close();
      await server.close();
    }
  });
}
