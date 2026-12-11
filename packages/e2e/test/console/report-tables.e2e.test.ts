// New Report tables stay Markdown in Lead/How, with real links and legible cells on both shells.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole } from "./page.ts";

let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
const at = 1_790_000_000_000;
const markdown = [
  "| Step | Result | Proof | Files |",
  "| --- | --- | --- | --- |",
  '| build | **passed** | [log](https://example.org/log) | `packages/example/src/long-file-name.ts` |',
  '| test | passed | https://example.org/tests | <img src=x onerror="alert(1)"> |',
].join("\n");
const id = "report:T1:1";
const surface = { messages: [
  { version: "1.0", createSurface: { surfaceId: id, catalogId: "https://example.org/pivot/catalogs/report/v1" } },
  { version: "1.0", updateComponents: { surfaceId: id, components: [
    { id: "root", component: "Report", children: ["lead", "how"] },
    { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
    { id: "how", component: "How", text: { "@path": "/content/how" } },
  ] } },
  { version: "1.0", updateDataModel: { surfaceId: id, path: "/", value: { content: { lead: markdown, how: markdown } } } },
] };

for (const viewport of [DESKTOP, PHONE]) {
  test(`${viewport.width} wide: Report text and how use readable Markdown tables, not picture objects`, async () => {
    const server = await startConsole({
      tickets: [{ ticketId: "T1", title: "Markdown results", status: "completed", updatedAt: at }],
      entries: { main: [{ id: "r1", kind: "report", at, text: markdown, report: { state: "ready", text: markdown, ticketId: "T1", seq: 1, receivedAt: at, surface } }], T1: [] },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/report/T1/1`, viewport);
      try {
        await page.waitForSelector(".report-page .markdown-table");
        assert.equal(await page.locator(".report-page .markdown-table").count(), 2);
        assert.equal(await page.locator(".report-page .picture-table").count(), 0);
        const table = page.locator(".report-page .markdown-table").first();
        assert.deepEqual(await table.locator("a").evaluateAll((links) => links.map((link) => link.getAttribute("href"))), ["https://example.org/log", "https://example.org/tests"]);
        assert.equal(await table.locator("strong").textContent(), "passed");
        assert.match((await table.locator("code").textContent()) ?? "", /long-file-name/);
        assert.equal(await table.locator("img, script").count(), 0);
        const cells = await table.locator("td").evaluateAll((nodes) => nodes.map((node) => ({ width: node.getBoundingClientRect().width, fontSize: Number.parseFloat(getComputedStyle(node).fontSize) })));
        assert.ok(cells.every((cell) => cell.width >= 90 && cell.fontSize >= 13), "cells remain legible instead of collapsing to a few letters");
        const wrap = page.locator(".report-page .tablewrap").first();
        assert.equal(await wrap.evaluate((element) => getComputedStyle(element).overflowX), "auto");
        if (viewport.width === PHONE.width) {
          await page.waitForSelector(".report-page .table-hint");
          const hintBox = await page.locator(".report-page .table-hint").first().boundingBox();
          const wrapBox = await wrap.boundingBox();
          assert.ok(hintBox !== null && wrapBox !== null && hintBox.y < wrapBox.y, "a long table announces scrolling before its rows, not after them");
          const before = await wrap.evaluate((element) => element.scrollLeft);
          await wrap.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
          assert.ok(await wrap.evaluate((element) => element.scrollLeft) > before, "the last columns can be reached without overflowing the page");
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
        }
        const dir = process.env.PIVOT_MARKDOWN_SCREENSHOT_DIR;
        if (dir !== undefined) {
          await mkdir(dir, { recursive: true });
          await wrap.evaluate((element) => { element.scrollLeft = 0; });
          await page.screenshot({ path: join(dir, `markdown-table-${viewport.width}.png`), animations: "disabled" });
        }
      } finally { await context.close(); }
    } finally { await server.close(); }
  });
}
