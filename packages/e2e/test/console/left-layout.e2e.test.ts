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
/**
 * One grey level per row of a screenshot clip, read back in the page: what the divider actually paints across its band.
 * A row is 0–255 of its pixels' mean channels, so an empty band's rows repeat one value and a painted line stands out.
 */
async function rowLevels(page: Page, clip: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): Promise<number[]> {
  const png = await page.screenshot({ clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height }, animations: "disabled", scale: "css" });
  return page.evaluate(async (data: string) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, canvas.width, canvas.height);
    const rows: number[] = [];
    for (let y = 0; y < canvas.height; y++) {
      let sum = 0;
      for (let x = 0; x < canvas.width; x++) {
        const at = (y * canvas.width + x) * 4;
        sum += pixels[at] + pixels[at + 1] + pixels[at + 2];
      }
      rows.push(Math.round(sum / (canvas.width * 3)));
    }
    return rows;
  }, png.toString("base64"));
}
/** The rows of a band that are not the band's own colour, by more than a hairline's worth of shading. */
function paintedRows(rows: readonly number[]): number[] {
  const counts = new Map<number, number>();
  for (const row of rows) counts.set(row, (counts.get(row) ?? 0) + 1);
  const band = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
  return rows.map((row, y) => ({ row, y })).filter(({ row }) => Math.abs(row - band) > 10).map(({ y }) => y);
}
/** Those rows as runs of adjacent rows: a 1px line snapped off the pixel grid leaves one run of two. */
function runs(rows: readonly number[]): number[][] {
  const runs: number[][] = [];
  for (const y of rows) {
    const run = runs.at(-1);
    if (run !== undefined && run.at(-1) === y - 1) run.push(y);
    else runs.push([y]);
  }
  return runs;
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
test("the divider is one hairline whose grab area lies over the panes and still drags", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, { width: 1440, height: 900 });
  try {
    await page.focus('.sidebar summary[aria-label="사이드바 배치"]');
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.waitForSelector(`${area}[data-layout="split"]`);
    const gutter = page.getByRole("separator", { name: "사이드바 높이", exact: true });
    // The band the pointer can grab: a full target, centred on the line, lying over the panes' facing edges.
    const band = await gutter.boundingBox();
    assert.ok(band);
    assert.ok(band.height >= 24, `the grab area is ${band.height}px tall`);
    assert.equal(await gutter.evaluate((element) => getComputedStyle(element).cursor), "row-resize");
    // The height it takes from the column: the hairline itself, not the band.
    const [upper, lower] = await page.locator(".sidebar .left-pane").evaluateAll((panes) => panes.map((pane) => pane.getBoundingClientRect().toJSON() as { readonly top: number; readonly bottom: number }));
    const gap = lower!.top - upper!.bottom;
    assert.ok(gap >= 0 && gap <= 1, `the panes are ${gap}px apart`);
    const seam = (upper!.bottom + lower!.top) / 2;
    const x = band.x + band.width / 2;
    // Both panes' edges are the separator, all the way to the ends of the band, and the pointer says how to drag it.
    assert.deepEqual(await page.evaluate(({ x, at }) => at.map((y) => { const element = document.elementFromPoint(x, y); return element === null ? "nothing" : `${element.getAttribute("aria-label")}:${getComputedStyle(element).cursor}`; }), { x, at: [-11, -6, 0, 6, 11].map((offset) => seam + offset) }), Array.from({ length: 5 }, () => "사이드바 높이:row-resize"));
    // What a person sees at the seam: one line, not two, and pointing at it fills nothing. The clip is a narrow slice
    // down the middle of the band and just two rows either side of the seam, where neither pane's tab strip nor its list
    // draws anything, so only the divider's own paint is in it.
    const clip = { x: band.x + band.width / 2 - 5, y: seam - 2, width: 10, height: 5 };
    const resting = await rowLevels(page, clip);
    const lines = runs(paintedRows(resting));
    assert.equal(lines.length, 1, `the band paints ${lines.length} lines, not one: ${resting.join(",")}`);
    const line = lines[0]!;
    assert.ok(line.length <= 2, `the line is ${line.length}px tall: ${resting.join(",")}`);
    assert.ok(line.every((y) => Math.abs(y - 2) <= 1), `the line is at the seam, not on a pane edge: ${resting.join(",")}`);
    await shot(page, "split-hairline");
    await page.mouse.move(x, seam);
    const hovered = await rowLevels(page, clip);
    assert.equal(runs(paintedRows(hovered)).length, 1, `hovering fills the band: ${hovered.join(",")}`);
    assert.ok(Math.min(...paintedRows(hovered).map((y) => hovered[y]!)) < Math.min(...line.map((y) => resting[y]!)), "the hovered line is stronger");
    await shot(page, "split-hairline-hover");
    // Dragging the line, rather than a pane, still resizes, and a double-click still resets it.
    await page.mouse.down();
    await page.mouse.move(x, seam - 60, { steps: 8 });
    await page.mouse.up();
    assert.ok(Number(await gutter.getAttribute("aria-valuenow")) < 50, "dragging the hairline up shrinks the top pane");
    const moved = await gutter.boundingBox();
    assert.ok(moved);
    await page.mouse.dblclick(x, moved.y + moved.height / 2);
    assert.equal(await gutter.getAttribute("aria-valuenow"), "50", "a double-click on the line still resets the split");
  } finally { await context.close(); }
});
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
