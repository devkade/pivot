import assert from "node:assert/strict";
import { test } from "node:test";
import { DESKTOP, launchBrowser, openConsole, startConsole } from "./page.ts";

test("the installed worker passes a notification click to the linked Report", async () => {
  const at = 1_790_000_000_000;
  const report = { state: "ready", ticketId: "T1", seq: 1, text: "Completed work", receivedAt: at };
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Release", status: "completed", updatedAt: at, latestReport: report }],
    entries: { main: [{ id: "r1", at, kind: "report", report }] },
  });
  const browser = await launchBrowser();
  const { page, context } = await openConsole(browser, server.url, DESKTOP);
  try {
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/push.js");
      await navigator.serviceWorker.ready;
    });
    const worker = context.serviceWorkers()[0]!;
    // Substitute only the OS banner and window opening (which requires a trusted user gesture).
    const banner = await worker.evaluate(() => {
      let url = "";
      let path = "";
      let title = "";
      let body = "";
      const scope = globalThis as unknown as { registration: object; clients: object };
      Object.assign(scope.clients, { openWindow: async (link: string) => { url = link; } });
      Object.assign(scope.registration, { showNotification: async (heading: string, options: NotificationOptions) => { title = heading; body = options.body ?? ""; path = options.data; } });
      const waitUntil = () => {};
      dispatchEvent(Object.assign(new Event("push"), { waitUntil, data: { json: () => ({ title: "Pivot · 작업 완료 · T-1", body: "보고서에서 결과를 확인하세요.", path: "#/report/T1/1", tag: "one" }) } }));
      dispatchEvent(Object.assign(new Event("notificationclick"), { waitUntil, notification: { data: path, close() {} } }));
      return { url, title, body };
    });
    assert.deepEqual(banner, { url: new URL("/#/report/T1/1", server.url).href, title: "Pivot · 작업 완료 · T-1", body: "보고서에서 결과를 확인하세요." });
    await page.goto(banner.url);
    await page.locator(".report-page[data-report-view='report:T1:1']").waitFor();
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
