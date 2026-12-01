import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { expandReportSurface, REPORT_CATALOG_ID, type ReportSurfaceInput } from "@pivot/extension-api";
import type { Browser, Locator } from "playwright-core";
import { launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

const LEAD = "The build passes again: the lockfile now pins left-pad 1.3.0, which the registry still serves.";
const HOW = "Read the failing install log, found the registry had removed 1.3.1, pinned the last published version and rebuilt from a clean cache.";
const CHANGED = ["  package.json", "~ package-lock.json", "+ scripts/check-lock.ts", "- scripts/old-pin.sh"];
const FILES = ["package-lock.json", "scripts/check-lock.ts"];
const ACTORS = ["npm ci", "registry", "lockfile"];
const MESSAGES = [
  { from: "npm ci", to: "lockfile", label: "read pin 1.3.0" },
  { from: "npm ci", to: "registry", label: "GET left-pad@1.3.0" },
  { from: "registry", to: "npm ci", label: "200 tarball" },
];
const COMMANDS = [
  { command: "npm ci", output: ["added 412 packages in 9s"] },
  { command: "npm test", output: ["tests 128, pass 128, fail 0"] },
];
const QUESTION = "Keep the pin, or move off left-pad?";
const PREVIEW = ['- import leftPad from "left-pad"', "+ const pad = (s, n) => s.padStart(n)"];
const PIN = { label: "Keep the pin", result: "Done now; the pin needs a bump when 1.3.x moves.", recommended: true };
const REPLACE = { label: "Replace left-pad with String.prototype.padStart", result: "One more Assignment, ~6 files change.", preview: { type: "diff" as const, lines: PREVIEW } };
const DIFFERENCES = "Added scripts/check-lock.ts, which the brief did not ask for, so CI catches a removed pin next time.";
const SUMMARY = "Ready: the build passes again; the lockfile pins left-pad 1.3.0.";

const INPUT: ReportSurfaceInput = {
  messages: [
    { version: "v0.9", createSurface: { surfaceId: "report", catalogId: REPORT_CATALOG_ID } },
    { version: "v0.9", updateComponents: { surfaceId: "report", components: [{ id: "root", component: "Report" }] } },
    {
      version: "v0.9",
      updateDataModel: {
        surfaceId: "report", path: "/",
        value: {
          lead: LEAD, how: HOW, changed: { lines: CHANGED, files: FILES },
          picture: { type: "sequence", actors: ACTORS, messages: MESSAGES },
          commands: COMMANDS, next: { question: QUESTION, options: [PIN, REPLACE] }, differences: DIFFERENCES,
        },
      },
    },
  ],
};

const TICKET = { ticketId: "T7", title: "Fix the flaky build", status: "completed", updatedAt: Date.now() };
let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [TICKET],
    entries: {
      [TICKET.ticketId]: [{
        id: "report.1",
        kind: "report",
        at: TICKET.updatedAt,
        text: `[report ticket ${TICKET.ticketId}] state: ready; answer in plain text in this conversation\n${SUMMARY}`,
        surface: expandReportSurface(INPUT),
      }],
    },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function assertFits(report: Locator): Promise<void> {
  const overflow = await report.evaluate((root) => {
    const failures: string[] = [];
    const viewportWidth = document.documentElement.clientWidth;
    for (let node: Element | null = root; node; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1) failures.push(`${node.localName}: ${node.scrollWidth} > ${node.clientWidth}`);
    }
    const reportBox = root.getBoundingClientRect();
    for (const node of [root, ...root.querySelectorAll("*")]) {
      const box = node.getBoundingClientRect();
      if (box.width === 0) continue;
      if ((node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1) || box.left < Math.max(0, reportBox.left) - 1 || box.right > Math.min(viewportWidth, reportBox.right) + 1) {
        failures.push(`${node.localName}: ${node.textContent?.trim().slice(0, 80)}`);
      }
    }
    return failures;
  });
  assert.deepEqual(overflow, [], "the report and its containers fit without sideways scrolling or clipping");
}

for (const viewport of [{ width: 1440, height: 900 }, PHONE]) {
  test(`synthetic Report at ${viewport.width}×${viewport.height} in light mode`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/${TICKET.ticketId}`, viewport, { colorScheme: "light", reducedMotion: "reduce" });
    try {
      await page.getByRole(viewport === PHONE ? "heading" : "tab", { name: TICKET.title, exact: true }).waitFor();
      const lead = page.getByText(LEAD, { exact: true });
      await lead.waitFor();
      const report = page.locator(".report").filter({ has: lead });
      const headings = ["① how", "② changed", "③ picture", "commands checked", "④ next choices", "differences from the brief"];
      const labels = await report.getByRole("heading").allInnerTexts();
      assert.deepEqual(labels.map((text) => text.trim().toLowerCase()), headings);

      const text = await report.textContent();
      assert.ok(text, "the report has readable content");
      const expected = [
        LEAD, headings[0]!, HOW, headings[1]!, ...CHANGED.map((line) => line.trimStart()), "Files to open", ...FILES,
        headings[2]!, ...ACTORS, ...MESSAGES.flatMap(({ from, to, label }) => [`${from} → ${to}`, label]),
        headings[3]!, ...COMMANDS.flatMap(({ command, output }) => [`$ ${command}`, ...output]),
        headings[4]!, QUESTION, PIN.label, "Recommended", PIN.result, REPLACE.label, REPLACE.result, ...PREVIEW,
        headings[5]!, DIFFERENCES,
      ];
      let end = 0;
      for (const part of expected) {
        const at = text.toLowerCase().indexOf(part.toLowerCase(), end);
        assert.notEqual(at, -1, `missing or out of order: ${part}`);
        end = at + part.length;
      }
      await report.getByText(/^recommended$/i).waitFor();
      assert.equal(await report.getByRole("button").count(), 0, "next choices are display-only");
      await assertFits(report);

      const directory = process.env.PIVOT_REPORT_SCREENSHOTS;
      if (directory) {
        await mkdir(directory, { recursive: true });
        // The transcript starts at the newest content; show the lead first when the report is taller than the viewport.
        await report.evaluate((node) => node.scrollIntoView({ block: "start", inline: "nearest" }));
        await page.screenshot({ path: join(directory, `a2ui-${viewport.width}.png`), animations: "disabled" });
      }
    } finally {
      await context.close();
    }
  });
}
