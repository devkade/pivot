import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, PHONE, launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({ tickets: [{ ticketId: "T1", title: "Check a build", status: "working", updatedAt: 1000 }], entries: { main: [], T1: [] } });
  browser = await launchBrowser();
});
after(async () => { await browser?.close(); await server?.close(); });

for (const viewport of [DESKTOP, PHONE]) {
  test(`working feedback before text, through tools, across tabs and reduced motion at ${viewport.width}`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    try {
      if (viewport === PHONE) await page.click(".drawer-left-toggle");
      await page.click('[title="Main 중앙 탭 열기"]');
      server.say.hold();
      await page.fill("textarea:visible", "Check now");
      await page.click('button[aria-label="보내기"]:visible');
      await page.waitForSelector(".conv-working:visible");
      assert.match((await page.locator(".conv-working:visible").textContent()) ?? "", /보내는 중/);
      assert.ok(await page.locator(".session-working:visible").count() > 0);
      server.say.release();
      await page.waitForFunction(() => document.querySelector(".conv-working")?.textContent?.includes("응답 대기 중"));
      server.activity("main", { kind: "model", id: "run-1" });
      await page.waitForFunction(() => document.querySelector(".conv-working")?.textContent?.includes("생각 중"));
      const spinner = page.locator(".conv-working:visible .working-spinner");
      assert.notEqual(await spinner.evaluate((el) => getComputedStyle(el).animationName), "none");
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(await spinner.evaluate((el) => getComputedStyle(el).animationName), "none");
      server.activity("main", { kind: "tool", id: "tool-1", name: "bash" });
      await page.waitForFunction(() => document.querySelector(".conv-working")?.textContent?.includes("도구 실행 중: bash"));
      server.activity("main", { kind: "waiting", id: "tool-1", name: "bash" });
      await page.waitForFunction(() => document.querySelector(".conv-working")?.textContent?.includes("대기 중: bash"));
      server.activity("main", undefined);
      await page.waitForSelector(".conv-working", { state: "detached" });
      await page.goto(`${server.url}#/ticket/T1`);
      await page.waitForSelector('.composer[data-view="ticket:T1"] textarea');
      await page.fill('.composer[data-view="ticket:T1"] textarea', "Check again");
      await page.click('.composer[data-view="ticket:T1"] button[aria-label="보내기"]');
      await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-working');
      server.activity("T1", { kind: "tool", id: "exec-tool", name: "bash" });
      await page.waitForFunction(() => document.querySelector('.conv[data-view="ticket:T1"] .conv-working')?.textContent?.includes("bash"));
      assert.ok(await page.locator('[role="tab"] .session-working:visible').count() > 0);
      if (viewport === DESKTOP) {
        await page.click('[aria-label="Ticket 목록"]');
        assert.equal(await page.locator('.nav-item .session-working').count(), 1);
      }
      await page.goto(`${server.url}#/main`);
      await page.waitForSelector('.conv[data-view="main"]');
      await page.waitForFunction(() => document.querySelector('[role="tab"] .session-working') === null);
      await page.goto(`${server.url}#/ticket/T1`);
      await page.waitForFunction(() => document.querySelector('.conv[data-view="ticket:T1"] .conv-working')?.textContent?.includes("bash"));
      server.activity("T1", undefined);
      await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-working', { state: "detached" });
      assert.equal(await page.locator('[role="tab"] .session-working:visible').count(), 0);
    } finally { server.say.release(); await context.close(); }
  });
}

test("a failed send becomes an inline error rather than a permanent spinner", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
  try {
    await page.route("**/api/say", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Unavailable" }) }));
    await page.click(".drawer-left-toggle");
    await page.click('[title="Main 중앙 탭 열기"]');
    await page.fill("textarea:visible", "Try this");
    await page.click('button[aria-label="보내기"]:visible');
    await page.waitForSelector('.conv-working[data-state="error"]:visible');
    assert.match((await page.locator(".conv-working:visible").textContent()) ?? "", /전송 실패: Unavailable/);
    assert.equal(await page.locator(".conv-working .working-spinner").count(), 0);
  } finally { await context.close(); }
});
