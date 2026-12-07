// A Report's A2UI surface in the built page against the real host: every Report component in the core's order, an
// option's preview, and the whole-surface fallback when a component is outside this page's catalog.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";

const AT = 1_790_000_000_000;
const TICKET = ".conv[data-view='ticket:T1']";
const CATALOG = "https://example.org/pivot/catalogs/report/v1";

let browser: Browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

const content = {
  lead: "The build passes.",
  how: "Rebuilt the wrapper.",
  changed: { lines: ["+ added.ts", "- removed.ts"], files: ["added.ts", "removed.ts"] },
  picture: { type: "table", columns: ["step", "result"], rows: [["build", "pass"]] },
  commands: [{ command: "npm run check", output: ["2065 pass"] }],
  evidence: "the whole test log",
  next: {
    question: "Ship it?",
    options: [
      { key: "a", label: "Ship", result: "merges after review", recommended: true, preview: { type: "tree", lines: ["preview line"] } },
      { key: "b", label: "Hold", result: "waits" },
    ],
  },
  differences: "None.",
};

const full = {
  messages: [
    { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId: CATALOG } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "report:T1:1",
        components: [
          { id: "root", component: "Report", children: ["lead", "how", "changed", "picture", "commands", "evidence", "next", "differences"] },
          { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
          { id: "how", component: "How", text: { "@path": "/content/how" } },
          { id: "changed", component: "Changed", lines: { "@path": "/content/changed/lines" }, files: { "@path": "/content/changed/files" } },
          { id: "picture", component: "Picture", picture: { "@path": "/content/picture" } },
          { id: "commands", component: "Commands", items: { "@path": "/content/commands" } },
          { id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } },
          { id: "next", component: "Next", question: { "@path": "/content/next/question" }, options: { "@path": "/content/next/options" } },
          { id: "differences", component: "Differences", text: { "@path": "/content/differences" } },
        ],
      },
    },
    { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { content, records: { ticketId: "T1", state: "ready", at: AT } } } },
  ],
};

const broken = {
  messages: [
    { version: "1.0", createSurface: { surfaceId: "report:T1:2", catalogId: CATALOG } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "report:T1:2",
        components: [
          { id: "root", component: "Report", children: ["lead", "mystery"] },
          { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
          { id: "mystery", component: "Mystery", text: "not in this catalog" },
        ],
      },
    },
    { version: "1.0", updateDataModel: { surfaceId: "report:T1:2", path: "/", value: { content: { lead: "Invisible." }, records: { ticketId: "T1", state: "ready", at: AT } } } },
  ],
};

async function shot(page: Page, name: string, row: string): Promise<void> {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (dir === undefined) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
  await page.locator(row).screenshot({ path: join(dir, `${name}-row.png`), animations: "disabled", scale: "css" });
}

const viewports: readonly { viewport: Viewport; name: string }[] = [
  { viewport: DESKTOP, name: "desktop" },
  { viewport: PHONE, name: "phone" },
];

for (const { viewport, name } of viewports) {
  test(`${viewport.width} wide: a Report's surface draws every part and falls back whole`, async () => {
    const server = await startConsole({
      tickets: [{ ticketId: "T1", title: "Draw the surface", status: "working", updatedAt: AT }],
      entries: {
        T1: [
          { id: "r1", at: AT, kind: "report", text: "Report: surface.", report: { state: "ready", text: "The build passes.", evidence: "the whole test log", ticketId: "T1", surface: full } },
          { id: "r2", at: AT + 1, kind: "report", text: "Report: broken.", report: { state: "ready", text: "An unknown component keeps this summary.", ticketId: "T1", surface: broken } },
        ],
      },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        const row = `${TICKET} .row.report[data-row-key="r1"]`;
        await page.waitForSelector(`${row} .report-surface`);
        const text = (await page.textContent(row)) ?? "";
        for (const part of ["The build passes.", "Rebuilt the wrapper.", "+ added.ts", "- removed.ts", "added.ts", "removed.ts", "$ npm run check", "2065 pass", "the whole test log", "Ship it?", "Ship", "merges after review", "추천", "Hold", "waits", "None.", "preview line"]) {
          assert.match(text, new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `the surface draws ${part}`);
        }
        assert.equal(await page.locator(`${row} .report-picture[data-picture="table"]`).count(), 1, "the Picture part is the existing table renderer");
        assert.equal(await page.locator(`${row} .report-picture[data-picture="tree"]`).count(), 1, "an option's preview is drawn inside its card");
        await page.locator(`${row} .report-evidence summary`).click();
        assert.match((await page.textContent(`${row} .report-evidence`)) ?? "", /the whole test log/);
        assert.doesNotMatch(text, /구조화된 부분을 표시할 수 없습니다/);

        const fallback = `${TICKET} .row.report[data-row-key="r2"]`;
        await page.waitForSelector(fallback);
        const fallbackText = (await page.textContent(fallback)) ?? "";
        assert.match(fallbackText, /An unknown component keeps this summary\./);
        assert.match(fallbackText, /구조화된 부분을 표시할 수 없습니다/);
        assert.equal(await page.locator(`${fallback} .report-surface`).count(), 0, "a broken surface is not half-drawn");
        await shot(page, `report-surface-${name}`, row);
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
    }
  });
}
