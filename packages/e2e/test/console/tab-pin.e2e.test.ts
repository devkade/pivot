import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test } from "node:test";
import { launchBrowser, openConsole, startConsole } from "./page.ts";

test("pinned Reports and Main survive reload, cleanup and delivered Ctrl+W; unpin permits closing", async () => {
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Pinned progress", status: "working", updatedAt: 1000 }],
    entries: { main: [{ id: "progress", at: 1000, kind: "report", text: "Progress worth keeping", report: { ticketId: "T1", seq: 1, state: "progress", text: "Progress worth keeping", receivedAt: 1000 } }] },
  });
  const browser = await launchBrowser();
  const { context, page } = await openConsole(browser, `${server.url}#/report/T1/1`, { width: 1440, height: 900 });
  try {
    await page.locator(".report-body").waitFor();
    assert.match((await page.locator(".report-body").textContent()) ?? "", /중간 보고는 Main 대화에서/);
    assert.doesNotMatch((await page.locator(".report-body").textContent()) ?? "", /Progress worth keeping/, "a saved interim tab redirects to Main without duplicating its body");
    const reportTab = page.locator('.tab:has([data-view="report:T1:1"])');
    await reportTab.hover();
    await reportTab.locator(".tab-pin").click();
    assert.equal(await reportTab.getAttribute("data-pinned"), "true");
    assert.equal(await reportTab.locator(".tab-close").isEnabled(), true);
    await page.reload();
    await reportTab.locator('.tab-pin[aria-pressed="true"]').waitFor();
    await page.locator('.tab-label[data-view="report:T1:1"]').focus();
    await page.keyboard.press("Control+w");
    assert.equal(await reportTab.count(), 1);
    await page.locator('.location-bar .report-action:has-text("Main 대화로")').click();
    await page.locator('.tab-label[data-view="main"][aria-selected="true"]').waitFor();
    assert.equal(await reportTab.count(), 1, "read-progress cleanup preserves the pin");
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("option", { name: "현재 탭 고정", exact: true }).click();
    assert.equal(await page.locator('.tab[data-pinned="true"]').count(), 2);
    await page.reload();
    await page.locator('.tab-label[data-view="main"][aria-selected="true"]').waitFor();
    assert.equal(await page.locator('.tab[data-pinned="true"]').count(), 2);
    await mkdir("../../.scratch/tab-pin", { recursive: true });
    await page.screenshot({ path: "../../.scratch/tab-pin/desktop.png", animations: "disabled", scale: "css" });
    await reportTab.locator(".tab-label").click();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("option", { name: "현재 탭 고정 해제", exact: true }).click();
    await reportTab.locator(".tab-label").focus();
    await page.keyboard.press("Control+w");
    await reportTab.waitFor({ state: "detached" });
    const mainTab = page.locator('.tab:has([data-view="main"])');
    assert.equal(await mainTab.getAttribute("data-pinned"), "true");
    await mainTab.locator(".tab-close").click();
    await mainTab.waitFor({ state: "detached" });
    await page.reload();
    await page.locator(".new-tab").waitFor();
    assert.equal(await page.locator('.tab[data-pinned="true"]').count(), 0, "explicit close drops the saved pin");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
