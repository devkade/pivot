// The Settings page's Input section, in a real browser: the mode a person picks is the one the page sends, and the row
// redraws from the host's answer rather than from the click.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DESKTOP, PHONE, launchBrowser, openConsole, startConsole } from "./page.ts";

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`Input: the default mode is written back from Settings and the composer keeps its shortcuts without the visible hint at ${name} width`, async () => {
    const server = await startConsole({ tickets: [], entries: { main: [] } });
    const browser = await launchBrowser();
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    const sent: unknown[] = [];
    const seen: string[] = [];
    page.on("pageerror", (error) => seen.push(`pageerror: ${error.message}`));
    page.on("response", (response) => {
      if (/\/api\/input$/.test(response.url())) seen.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/input")) sent.push(request.postDataJSON());
    });
    const input = '.composer[data-view="main"] .composer-input';
    try {
      await page.waitForSelector(input, { state: "visible" });
      assert.equal(await page.locator(".composer-hints").count(), 0, "the composer draws no shortcut hint");
      const composerWords = (await page.textContent('.composer[data-view="main"]')) ?? "";
      for (const hint of ["Esc 중지", "Shift+Enter", "queue로 보내기", "steer로 보내기"]) {
        assert.equal(composerWords.includes(hint), false, `the composer does not show ${hint}`);
      }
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
      await page.locator(".settings-back").click();
      await page.waitForSelector(input, { state: "visible" });
      assert.equal(await page.locator(".composer-hints").count(), 0, "the composer draws no shortcut hint after the mode change");
      // The shortcut sheet still names the saved mode, opened by its own key rather than a visible hint.
      await page.keyboard.press("Control+Shift+Slash");
      await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
      const rows = page.locator(".shortcut");
      assert.equal(await rows.filter({ hasText: "steer로 보내기" }).locator(".shortcut-keys").textContent(), "↵");
      assert.match(await rows.filter({ hasText: "queue로 보내기" }).locator(".shortcut-keys").textContent() ?? "", /^(⌥|Alt)↵$/);
      await page.keyboard.press("Escape");
      await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
      // Shift+Enter adds a line without sending; Enter sends as the saved mode; Option/Alt+Enter asks for the other one.
      await page.focus(input);
      await page.keyboard.type("line one");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("line two");
      assert.equal(await page.inputValue(input), "line one\nline two", "Shift+Enter inserts a newline");
      await page.waitForTimeout(100);
      assert.equal(server.sent.length, 0, "neither typing nor Shift+Enter sends");
      const plainRequest = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/say"));
      await page.keyboard.press("Enter");
      const plainBody = (await plainRequest).postDataJSON() as Record<string, unknown>;
      assert.equal(plainBody.text, "line one\nline two", "Enter sends the field's text");
      assert.equal("mode" in plainBody, false, "a plain Enter sends with the saved default mode");
      await page.waitForFunction((selector) => document.querySelector<HTMLTextAreaElement>(selector)?.value === "", input);
      await page.fill(input, "other way");
      const otherRequest = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/say"));
      await page.keyboard.press("Alt+Enter");
      const otherBody = (await otherRequest).postDataJSON() as Record<string, unknown>;
      assert.equal(otherBody.text, "other way", "Alt/Option+Enter sends the field's text");
      assert.equal(otherBody.mode, "other", "Alt/Option+Enter asks for the other mode");
      assert.deepEqual(seen.filter((line) => line.startsWith("pageerror:")), [], "the page reported no errors");
    } finally {
      await context.close();
      await browser.close();
      await server.close();
    }
  });
}
