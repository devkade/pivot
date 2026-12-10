// Sidebar docking: the same two lists in tabs or independently scrolling, persisted stacked panes.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({ tickets: [
    { ticketId: "T1", title: "Sidebar layout", status: "blocked", updatedAt: Date.now(), questions: [{ id: "q1", text: "Which layout?", blocking: true, askedAt: Date.now() }] },
    { ticketId: "T2", title: "Keep lists visible", status: "working", updatedAt: Date.now() },
  ], entries: { main: [{ id: "m1", at: Date.now(), kind: "assistant", text: "Inbox and Tickets can share tabs or stack in the sidebar." }] } });
  browser = await launchBrowser();
});
after(async () => { await browser?.close(); await server?.close(); });
const area = ".sidebar .left-pane-area";
async function shot(page: Page, name: string) {
  const dir = process.env.PIVOT_LEFT_LAYOUT_SCREENSHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
}
async function beginDrag(page: Page, view: "inbox" | "tickets") {
  const box = await page.locator(`.sidebar .left-${view}`).boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 15, { steps: 8 });
  await page.waitForSelector(".left-split-drop");
}
async function lowerDrop(page: Page) {
  const box = await page.locator(".left-split-drop").boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
  await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2);
  await page.waitForSelector(".left-split-drop.left-drop-active");
}
for (const bottom of ["tickets", "inbox"] as const) {
  test(`drag ${bottom} below, resize, reload, then drag back to merge`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 1440, height: 900 });
    try {
      assert.equal(await page.locator('.sidebar [role="tablist"]').count(), 1);
      assert.equal(await page.locator('.left-tickets .lview-count').textContent(), "1", "only the working Ticket, not the blocked one");
      await shot(page, "tabbed");
      await beginDrag(page, bottom);
      await lowerDrop(page);
      await shot(page, "dragging");
      await page.mouse.up();
      await page.waitForSelector(`${area}[data-layout="split"]`);
      assert.equal(await page.locator('.sidebar [role="tablist"]').count(), 2);
      assert.equal(await page.locator('.sidebar [role="tabpanel"]').count(), 2);
      assert.equal(await page.locator('.left-tickets .lview-count').textContent(), "1", "split tab still counts running work");
      assert.equal(await page.locator('#left-panel-tickets .lview-h .lview-count').textContent(), "2", "heading keeps the total");
      assert.equal(await page.locator(".sidebar .left-pane").last().locator('[role="tabpanel"]').getAttribute("id"), `left-panel-${bottom}`);
      await shot(page, "split");
      const gutter = page.getByRole("separator", { name: "사이드바 높이", exact: true });
      const box = await gutter.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + 70, { steps: 8 });
      await page.mouse.up();
      const ratio = await gutter.getAttribute("aria-valuenow");
      assert.ok(Number(ratio) > 50);
      await page.reload();
      await page.waitForSelector(`${area}[data-layout="split"]`);
      assert.equal(await gutter.getAttribute("aria-valuenow"), ratio);
      assert.equal(await page.locator(".sidebar .left-pane").last().locator('[role="tabpanel"]').getAttribute("id"), `left-panel-${bottom}`);
      await beginDrag(page, bottom);
      const strip = await page.locator(".sidebar .left-tab-row").first().boundingBox();
      assert.ok(strip);
      await page.mouse.move(strip.x + strip.width / 2, strip.y + strip.height / 2, { steps: 10 });
      await page.mouse.move(strip.x + strip.width / 2 + 1, strip.y + strip.height / 2);
      await page.waitForSelector(".left-tab-row.left-drop-active");
      await page.mouse.up();
      await page.waitForSelector(`${area}[data-layout="tabs"]`);
      assert.equal(await page.locator(`.left-${bottom}`).getAttribute("aria-selected"), "true");
      await page.reload();
      await page.waitForSelector(`${area}[data-layout="tabs"]`);
      assert.equal(await page.locator(`.left-${bottom}`).getAttribute("aria-selected"), "true");
    } finally { await context.close(); }
  });
}
test("keyboard menu splits and merges, tabs navigate, splitter arrows resize, phone ignores saved split", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 1280, height: 800 });
  try {
    await page.focus(".left-inbox");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator(".left-tickets").getAttribute("aria-selected"), "true");
    await page.focus('.sidebar summary[aria-label="사이드바 배치"]');
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.waitForSelector(`${area}[data-layout="split"]`);
    assert.equal(await page.locator('.sidebar [role="tabpanel"]').first().getAttribute("id"), "left-panel-tickets");
    const gutter = page.getByRole("separator", { name: "사이드바 높이", exact: true });
    await gutter.focus();
    await page.keyboard.press("ArrowUp");
    assert.equal(await gutter.getAttribute("aria-valuenow"), "45");
    await page.setViewportSize({ width: 800, height: 800 });
    await page.click('.body-bar .toggle-sidebar');
    await page.waitForSelector(`${area}[data-layout="split"]`);
    assert.equal(await page.locator('.sidebar [role="tabpanel"]:visible').count(), 2);
    await page.click('.sidebar .toggle-sidebar');
    await page.click('.body-bar .toggle-sidebar');
    assert.equal(await gutter.getAttribute("aria-valuenow"), "45");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click(".drawer-left-toggle");
    await page.waitForSelector('#phone-left .left-pane-area[data-layout="tabs"]');
    assert.equal(await page.locator('#phone-left .left-tickets .lview-count').textContent(), "1", "phone tab uses the same running count");
    assert.equal(await page.locator('#phone-left #left-panel-tickets .lview-h .lview-count').textContent(), "2", "phone heading keeps the total");
    assert.equal(await page.locator("#phone-left .left-layout-menu").count(), 0);
    assert.equal(await page.locator('#phone-left [draggable="true"]').count(), 0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForSelector(`${area}[data-layout="split"]`);
    assert.equal(await gutter.getAttribute("aria-valuenow"), "45");
    await page.focus('.sidebar .left-layout-menu summary >> nth=0');
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.waitForSelector(`${area}[data-layout="tabs"]`);
    await page.click(".sidebar .toggle-sidebar");
    await page.click('.body-bar .toggle-sidebar');
    await page.waitForSelector(`${area}[data-layout="tabs"]`);
  } finally { await context.close(); }
});
