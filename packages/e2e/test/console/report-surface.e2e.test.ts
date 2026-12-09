// A Report's A2UI surface in the built page against the real host: every Report component in the core's order, an
// option's preview, and the whole-surface fallback when a component is outside this page's catalog.
import assert from "node:assert/strict";
import { reportOf } from "@pivot/core";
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
  commands: [{ command: "pnpm run check", output: ["2065 pass"] }],
  evidence: "the whole test log",
  next: {
    question: "Ship it?",
    options: [
      { label: "Ship", result: "merges after review", recommended: true, preview: { type: "tree", lines: ["preview line"] } },
      { label: "Hold", result: "waits" },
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
    { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { content } } },
  ],
};

// A stored surface the core refuses (a component outside the report catalog): the core serves its id and the reason
// instead of the payload, the row falls back, and the browser console gets one trace naming the Report.
const ghost = {
  messages: [
    { version: "1.0", createSurface: { surfaceId: "report:T1:3", catalogId: CATALOG } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "report:T1:3",
        components: [
          { id: "root", component: "Report", children: ["ghost"] },
          { id: "ghost", component: "Ghost", text: { "@path": "/content/lead" } },
        ],
      },
    },
    { version: "1.0", updateDataModel: { surfaceId: "report:T1:3", path: "/", value: { content: { lead: "unreadable" } } } },
  ],
};

// Every entry is served through the core's own stored-entry reader (`reportOf`), so what the page receives is what a
// real host would send for the stored data.
const served = (id: string, seq: number, text: string, data: Record<string, unknown>) => ({
  id,
  at: AT,
  kind: "report",
  text,
  ...reportOf({ ticketId: "T1", state: "ready", text, seq, at: AT, ...data }),
});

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
  test(`${viewport.width} wide: a Report's surface draws every part and falls back when the core marks it unreadable`, async () => {
    const server = await startConsole({
      tickets: [{ ticketId: "T1", title: "Draw the surface", status: "working", updatedAt: AT }],
      entries: {
        T1: [
          served("r1", 1, "Report: surface.", { text: "The build passes.", evidence: "the whole test log", surface: full }),
          served("r2", 2, "Report: unreadable.", { text: "An unreadable surface keeps this summary.", surface: { messages: [] } }),
          served("r3", 3, "Report: ghost.", { text: "A surface the core cannot read keeps this summary.", surface: ghost }),
          served("r4", 4, "Report: holo.", { text: "A legacy Report with an unreadable picture.", evidence: "the whole test log", picture: { type: "holo", lines: [] } }),
          served("r5", 5, "Report: old tree.", { text: "A legacy Report with an old picture form.", picture: { type: "tree" } }),
        ],
      },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        const row = `${TICKET} .row.report[data-row-key="r1"]`;
        await page.waitForSelector(`${row} .report-surface`);
        const text = (await page.textContent(row)) ?? "";
        for (const part of ["The build passes.", "Rebuilt the wrapper.", "+ added.ts", "- removed.ts", "added.ts", "removed.ts", "$ pnpm run check", "2065 pass", "the whole test log", "Ship it?", "Ship", "merges after review", "추천", "Hold", "waits", "None.", "preview line"]) {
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
        assert.match(fallbackText, /An unreadable surface keeps this summary\./);
        assert.match(fallbackText, /구조화된 부분을 표시할 수 없습니다/);
        assert.equal(await page.locator(`${fallback} .report-surface`).count(), 0, "an unreadable surface is not half-drawn");

        // The core's refusal leaves a trace outside the page once per Report, naming the stored id and the reason:
        // reload so the console listener below sees the first draw.
        const warnings: string[] = [];
        const listener = (message: { type(): string; text(): string }): void => {
          if (message.type() === "warning") warnings.push(message.text());
        };
        page.on("console", listener);
        await page.reload();
        const ghostRow = `${TICKET} .row.report[data-row-key="r3"]`;
        await page.waitForSelector(ghostRow);
        assert.match((await page.textContent(ghostRow)) ?? "", /구조화된 부분을 표시할 수 없습니다/);
        assert.ok(
          warnings.some((line) => line.includes("surface=report:T1:3") && line.includes("reason=invalid") && line.includes("report=r3")),
          `the fallback is traced in the console: ${warnings.join("; ")}`,
        );
        assert.ok(
          warnings.some((line) => line.includes("surface=unknown") && line.includes("reason=invalid") && line.includes("report=r2")),
          `a refused surface with no readable id is traced by its Report: ${warnings.join("; ")}`,
        );
        page.off("console", listener);

        // A legacy Report with a picture the core refuses still names it in the page, for an unknown kind and a known
        // kind in an old representation that cannot feed its own renderer.
        const holoRow = `${TICKET} .row.report[data-row-key="r4"]`;
        await page.waitForSelector(holoRow);
        assert.match((await page.textContent(holoRow)) ?? "", /표시할 수 없는 그림입니다 \(holo\)/);
        const treeRow = `${TICKET} .row.report[data-row-key="r5"]`;
        await page.waitForSelector(treeRow);
        assert.match((await page.textContent(treeRow)) ?? "", /표시할 수 없는 그림입니다 \(tree\)/);
        assert.equal(await page.locator(`${treeRow} .report-picture[data-picture="tree"]`).count(), 0, "the tree renderer did not run on a payload without lines");
        await shot(page, `report-surface-${name}`, row);
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
    }
  });
}
