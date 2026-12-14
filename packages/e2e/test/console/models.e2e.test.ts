import assert from "node:assert/strict";
import { test } from "node:test";
import { DESKTOP, PHONE, launchBrowser, openConsole, startConsole } from "./page.ts";

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`Models: Executor level-only save and inherited default at ${name} width`, async () => {
    const server = await startConsole({ tickets: [], entries: { main: [] } });
    const browser = await launchBrowser();
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    const sent: unknown[] = [];
    const seen: string[] = [];
    page.on("pageerror", (error) => seen.push(`pageerror: ${error.message}`));
    page.on("requestfailed", (request) => seen.push(`requestfailed: ${request.url()} ${request.failure()?.errorText ?? ""}`));
    page.on("response", (response) => {
      if (/\/api\/(models|agents)/.test(response.url())) seen.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    let level: string | undefined;
    const rows = () => [
      { role: "main", model: { provider: "test", model: "main" }, thinkingLevel: "medium", path: "config.json", inEffect: true },
      { role: "executor", model: { provider: "test", model: "executor" }, thinkingLevel: level, inheritedThinkingLevel: "medium", path: "config.json", inEffect: true },
    ];
    try {
      // The Settings page has a second panel that reads its own route; this test is about the Models one, so it answers
      // it from the file the same way and never lets a host without an Input panel report an error beside the rows.
      await page.route(/\/api\/input$/, (route) => route.fulfill({ json: { input: { mode: "queue", source: "settings", path: "config.json", inEffect: true } } }));
      await page.route(/\/api\/agents\?/, (route) => route.fulfill({ json: { settings: {}, catalogue: { items: [
        { provider: "test", model: "main", contextWindow: 1000, thinkingLevels: ["off", "medium", "high"] },
        { provider: "test", model: "executor", contextWindow: 1000, thinkingLevels: ["off", "high"] },
      ] } } }));
      await page.route(/\/api\/models$/, async (route) => {
        if (route.request().method() === "GET") return route.fulfill({ json: { roles: rows() } });
        const body = route.request().postDataJSON();
        sent.push(body);
        level = body.thinkingLevel ?? undefined;
        await route.fulfill({ json: { row: rows()[1], applied: "live" } });
      });
      await page.keyboard.press("Control+Comma");
      const selector = 'select[aria-label="Executor (새 Ticket) 사고 수준"]';
      try {
        await page.waitForSelector(selector);
      } catch (cause) {
        const drawn = await page.evaluate(() => ({ shell: document.querySelector("#app")?.getAttribute("data-shell"), settings: document.querySelector(".settings-page")?.textContent, selects: Array.from(document.querySelectorAll("select")).map((select) => select.getAttribute("aria-label")) })).catch((error: unknown) => ({ diagnosticError: String(error) }));
        throw new Error(`Executor selector did not appear: ${JSON.stringify({ seen, drawn })}`, { cause });
      }
      assert.equal(await page.inputValue(selector), "");
      assert.match(await page.textContent(selector) ?? "", /상속.*중간/);
      assert.deepEqual(await page.locator(`${selector} option`).evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)), ["", "off", "high"]);
      await page.selectOption(selector, "high");
      await page.waitForFunction(() => document.querySelector(".ext-note")?.textContent?.includes("저장했습니다"));
      assert.equal(await page.inputValue(selector), "high");
      assert.equal(await page.inputValue('select[aria-label="Main 사고 수준"]'), "medium");
      await page.selectOption(selector, "");
      await page.waitForFunction(() => !(document.querySelector('select[aria-label="Executor (새 Ticket) 사고 수준"]') as HTMLSelectElement)?.disabled);
      assert.deepEqual(sent, [{ role: "executor", thinkingLevel: "high" }, { role: "executor", thinkingLevel: null }]);
      assert.equal(await page.inputValue(selector), "");
      assert.equal(await page.locator(".settings-page").evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    } finally {
      await context.close();
      await browser.close();
      await server.close();
    }
  });
}
