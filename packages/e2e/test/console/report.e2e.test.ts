import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { expandReportSurface, REPORT_CATALOG_ID, type ReportSurfaceInput } from "@pivot/extension-api";
import type { Browser, Locator, Page } from "playwright-core";
import { launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer, type Viewport } from "./page.ts";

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
const QUESTION = "Keep the left-pad pin, or replace left-pad with String.prototype.padStart?";
const QUESTION_LINE = `question q1 (blocking): ${QUESTION}`;
const CHOICE_LEAD = "The pin works, but left-pad is unmaintained. I need your choice before changing more code.";
const CHOICE_HOW = "Searched the repo for left-pad: 6 call sites in 4 files, all padding version strings to a fixed width.";
const TREE = ["src/", "  version.ts      (3 calls)", "  report.ts       (1 call)", "scripts/", "  release.ts      (1 call)", "  check-lock.ts   (1 call)"];
const PREVIEW = ['- import leftPad from "left-pad"', "+ const pad = (s: string, n: number) => s.padStart(n)"];
const PIN = { label: "Keep the pin", result: "Nothing changes now; the pin needs a bump when 1.3.x moves." };
const REPLACE = {
  label: "Replace with padStart", result: "One more Assignment; 4 files change and left-pad leaves package.json.",
  recommended: true, preview: { type: "diff" as const, lines: PREVIEW },
};
const DIFFERENCES = "Added scripts/check-lock.ts, which the brief did not ask for, so CI catches a removed pin next time.";
const SUMMARY = "Ready: the build passes again; the lockfile pins left-pad 1.3.0.";
const EVIDENCE = "evidence: npm test: 128 pass, 0 fail";
const WITHDRAWN = "question q0 withdrawn: Old question";
const ATTENTION_SUMMARY = "Going ahead with the recommended option; tell me if you want the other one.";
const ATTENTION_LEAD = "Carrying on with the recommended option: keep the name, and split the script into two steps.";
const ATTENTION_HOW = "The script both builds and uploads; I am splitting it so a failed upload can be retried alone.";
const ATTENTION_QUESTION = "Rename scripts/release.ts to scripts/publish.ts, or keep the name?";
const ATTENTION_LINE = `question q2 (non-blocking): ${ATTENTION_QUESTION}`;
const KEEP_NAME = { label: "Keep the name", result: "Nothing else changes; callers keep working.", recommended: true };
const RENAME = { label: "Rename to publish.ts", result: "3 callers and the CI job change in the next Assignment." };

function surface(value: ReportSurfaceInput["messages"][2]["updateDataModel"]["value"]) {
  return expandReportSurface({ messages: [
    { version: "v0.9", createSurface: { surfaceId: "report", catalogId: REPORT_CATALOG_ID } },
    { version: "v0.9", updateComponents: { surfaceId: "report", components: [{ id: "root", component: "Report" }] } },
    { version: "v0.9", updateDataModel: { surfaceId: "report", path: "/", value } },
  ] });
}

const COMPLETE = { ticketId: "T7", title: "Fix the flaky build", status: "completed", updatedAt: Date.now() };
const CHOICE = { ticketId: "T9", title: "Move off left-pad", status: "blocked", updatedAt: COMPLETE.updatedAt };
const ATTENTION = { ticketId: "T10", title: "Tidy the release script", status: "attention", updatedAt: COMPLETE.updatedAt };
const CHOICE_SUMMARY = "Blocked: left-pad is unmaintained; keep the pin or replace it?";
const TEXT_ONLY = "<b>Text-only report</b>\nevidence: install log checked";
const LITERAL = "<b>Literal report lead</b>";
let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [COMPLETE, CHOICE, ATTENTION],
    entries: {
      T7: [{
        id: "report.1", kind: "report", at: COMPLETE.updatedAt,
        text: `[report ticket T7] state: ready; reply in thread fake-thread-T7\n${SUMMARY}`,
        surface: surface({
          lead: LEAD, how: HOW, changed: { lines: CHANGED, files: FILES },
          picture: { type: "sequence", actors: ACTORS, messages: MESSAGES }, commands: COMMANDS, differences: DIFFERENCES,
        }),
      }],
      T9: [{
        id: "report.2", kind: "report", at: CHOICE.updatedAt,
        text: `[report ticket T9] state: blocked; reply in thread fake-thread-T9\n${CHOICE_SUMMARY}\n${QUESTION_LINE}`,
        surface: surface({
          lead: CHOICE_LEAD, how: CHOICE_HOW, picture: { type: "tree", lines: TREE },
          next: { question: QUESTION, options: [PIN, REPLACE] },
        }),
      }],
      T10: [{
        id: "report.5", kind: "report", at: ATTENTION.updatedAt,
        text: `[report ticket T10] state: progress; reply in thread fake-thread-T10\n${ATTENTION_SUMMARY}\n${ATTENTION_LINE}`,
        surface: surface({
          lead: ATTENTION_LEAD, how: ATTENTION_HOW,
          next: { question: ATTENTION_QUESTION, options: [KEEP_NAME, RENAME] },
        }),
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

async function assertReport(report: Locator, label: string, headings: string[], expected: string[]): Promise<void> {
  const badge = report.locator(".report-meta .chip");
  await badge.waitFor();
  assert.equal(await badge.textContent(), label);
  assert.deepEqual(await report.getByRole("heading").allTextContents(), headings);
  const text = await report.textContent();
  assert.ok(text, "the report has readable content");
  let end = 0;
  for (const part of expected) {
    const at = text.indexOf(part, end);
    assert.notEqual(at, -1, `missing or out of order: ${part}`);
    end = at + part.length;
  }
  await assertFits(report);
}

async function assertReportTone(report: Locator, tone: string, token: string): Promise<void> {
  const { edge, chip, expected } = await report.evaluate((node, { tone, token }) => {
    const sample = document.createElement("span");
    sample.style.color = `var(${token})`;
    node.append(sample);
    const expected = getComputedStyle(sample).color;
    sample.remove();
    return { edge: getComputedStyle(node).borderLeftColor, chip: getComputedStyle(node.querySelector(`.chip-${tone}`)!).color, expected };
  }, { tone, token });
  assert.equal(edge, chip, `the ${tone} report and its label share a tone`);
  assert.equal(edge, expected, `the ${tone} tone uses ${token}`);
}

async function exportScreenshots(page: Page, report: Locator, kind: string, viewport: Viewport): Promise<void> {
  const directory = process.env.PIVOT_REPORT_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  const stem = `a2ui-${kind}-${viewport.width}`;
  const capture = async (suffix: string) => {
    await report.evaluate((node) => node.scrollIntoView({ block: "start", inline: "nearest" }));
    await page.evaluate(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      return promise;
    });
    await page.screenshot({ path: join(directory, `${stem}${suffix}.png`), animations: "disabled" });
  };
  await capture("");
  await page.setViewportSize({ width: viewport.width, height: viewport === PHONE ? 2600 : 2000 });
  await capture("-full");
}

for (const viewport of [{ width: 1440, height: 900 }, PHONE]) {
  for (const [kind, ticket] of [["complete", COMPLETE], ["choice", CHOICE], ["attention", ATTENTION]] as const) {
    test(`${kind} Report at ${viewport.width}×${viewport.height} in light mode`, async () => {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/${ticket.ticketId}`, viewport, { colorScheme: "light", reducedMotion: "reduce" });
      try {
        await page.getByRole(viewport === PHONE ? "heading" : "tab", { name: ticket.title, exact: true }).waitFor();
        const report = page.locator(`.report[title^='[report ticket ${ticket.ticketId}]']`);
        if (kind === "complete") {
          await assertReport(report, "완료 보고", ["① how", "② changed", "③ picture", "commands checked", "differences from the brief"], [
            LEAD, HOW, ...CHANGED, "Files to open", ...FILES, ...ACTORS,
            ...MESSAGES.flatMap(({ from, to, label }) => [`${from} → ${to}`, label]),
            ...COMMANDS.flatMap(({ command, output }) => [`$ ${command}`, ...output]), DIFFERENCES,
          ]);
          assert.equal(await report.locator(".report-choices, .chip-blocked, .chip-attention").count(), 0);
          assert.equal(await report.getByText(SUMMARY, { exact: true }).count(), 0);
        } else if (kind === "choice") {
          await assertReport(report, "Blocked · 답이 필요합니다", ["① how", "③ picture", "④ next choices"], [
            CHOICE_LEAD, QUESTION_LINE, CHOICE_HOW, ...TREE, QUESTION, PIN.label, PIN.result,
            REPLACE.label, "Recommended", REPLACE.result, ...PREVIEW,
          ]);
          await report.locator(".report-text").getByText(QUESTION_LINE, { exact: true }).waitFor();
          await assertReportTone(report, "blocked", "--error");
          assert.equal(await report.getByText("Recommended", { exact: true }).count(), 1);
          assert.equal(await report.locator(".report-choice").count(), 2);
          assert.equal(await report.getByRole("button").count(), 0, "next choices are display-only");
          assert.equal(await report.getByText(CHOICE_SUMMARY, { exact: true }).count(), 0);
        } else {
          await assertReport(report, "Attention · 추천안으로 진행 중", ["① how", "④ next choices"], [
            ATTENTION_LEAD, ATTENTION_LINE, ATTENTION_HOW, ATTENTION_QUESTION,
            KEEP_NAME.label, "Recommended", KEEP_NAME.result, RENAME.label, RENAME.result,
          ]);
          await report.locator(".report-text").getByText(ATTENTION_LINE, { exact: true }).waitFor();
          await report.locator(".report-choice").filter({ hasText: KEEP_NAME.label }).getByText("Recommended", { exact: true }).waitFor();
          assert.equal(await report.getByText("Recommended", { exact: true }).count(), 1);
          await assertReportTone(report, "attention", "--warn");
        }
        await exportScreenshots(page, report, kind, viewport);
      } finally {
        await context.close();
      }
    });
  }
}

test("reports keep literal text and a standalone text fallback", async () => {
  const tail = `${EVIDENCE}\n${WITHDRAWN}`;
  const fallbackServer = await startConsole({ tickets: [], entries: { main: [
    { id: "report.3", kind: "report", at: COMPLETE.updatedAt, text: `[report ticket T7] state: progress\n${TEXT_ONLY}` },
    { id: "report.4", kind: "report", at: COMPLETE.updatedAt, text: `[report ticket T7] state: ready\n${SUMMARY}\n${tail}`, surface: surface({
      lead: LITERAL, how: "Checked", picture: { type: "code", lines: ["<script>Literal output</script>"] },
      changed: { lines: [], files: [] }, commands: [], next: { question: "Old question", options: [] }, differences: "none",
    }) },
  ] } });
  try {
    const { context, page } = await openConsole(browser, fallbackServer.url, PHONE);
    try {
      const structured = page.locator(".report-surface").filter({ hasText: LITERAL });
      await structured.getByText(LITERAL, { exact: true }).waitFor();
      const body = structured.locator(".report-text");
      assert.ok(await body.isVisible(), "evidence and withdrawal are visible beside the lead");
      assert.equal(await body.textContent(), tail);
      assert.equal(await structured.getByText(SUMMARY, { exact: true }).count(), 0);
      await page.getByText("<script>Literal output</script>", { exact: true }).waitFor();
      const fallback = page.locator(".report-text").filter({ hasText: "Text-only report" });
      await fallback.waitFor();
      assert.equal(await fallback.textContent(), TEXT_ONLY);
    } finally {
      await context.close();
    }
  } finally {
    await fallbackServer.close();
  }
});
