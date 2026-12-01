import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import type { ReportFields } from "@pivot/extension-api";
import type { Browser, Locator, Page } from "playwright-core";
import { launchBrowser, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";

const at = 1_790_000_000_000;
const completeTitle = "Fix the flaky build";
const summary = "Ready: the build passes again; the lockfile pins left-pad 1.3.0.";
const completeFields = {
  lead: "The build passes again: the lockfile now pins left-pad 1.3.0, which the registry still serves.",
  how: "Read the failing install log, found the registry had removed 1.3.1, pinned the last published version and rebuilt from a clean cache.",
  changed: {
    lines: ["  package.json", "~ package-lock.json", "+ scripts/check-lock.ts", "- scripts/old-pin.sh"],
    files: ["package-lock.json", "scripts/check-lock.ts"],
  },
  picture: {
    type: "sequence",
    actors: ["npm ci", "registry", "lockfile"],
    messages: [
      { from: "npm ci", to: "lockfile", label: "read pin 1.3.0" },
      { from: "npm ci", to: "registry", label: "GET left-pad@1.3.0" },
      { from: "registry", to: "npm ci", label: "200 tarball" },
    ],
  },
  verified: [
    { command: "npm ci", output: ["added 412 packages in 9s"] },
    { command: "npm test", output: ["tests 128, pass 128, fail 0"] },
  ],
  divergence: "Added scripts/check-lock.ts, which the brief did not ask for, so CI catches a removed pin next time.",
} as const satisfies ReportFields;

const choiceTitle = "Move off left-pad";
const choiceQuestion = "Keep the left-pad pin, or replace left-pad with String.prototype.padStart?";
const questionLine = `question q1 (blocking): ${choiceQuestion}`;
const choiceFields = {
  lead: "The pin works, but left-pad is unmaintained. I need your choice before changing more code.",
  how: "Searched the repo for left-pad: 6 call sites in 4 files, all padding version strings to a fixed width.",
  picture: { type: "tree", lines: ["src/", "  version.ts      (3 calls)", "  report.ts       (1 call)", "scripts/", "  release.ts      (1 call)", "  check-lock.ts   (1 call)"] },
  next: {
    question: choiceQuestion,
    options: [
      { label: "Keep the pin", result: "Nothing changes now; the pin needs a bump when 1.3.x moves." },
      {
        label: "Replace with padStart",
        result: "One more Assignment; 4 files change and left-pad leaves package.json.",
        recommended: true,
        preview: { type: "diff", lines: ['- import leftPad from "left-pad"', "+ const pad = (s: string, n: number) => s.padStart(n)"] },
      },
    ],
  },
} as const satisfies ReportFields;

const attentionTitle = "Tidy the release script";
const attentionQuestion = "Rename scripts/release.ts to scripts/publish.ts, or keep the name?";
const attentionLine = `question q2 (non-blocking): ${attentionQuestion}`;
const attentionFields = {
  lead: "Carrying on with the recommended option: keep the name, and split the script into two steps.",
  how: "The script both builds and uploads; I am splitting it so a failed upload can be retried alone.",
  next: {
    question: attentionQuestion,
    options: [
      { label: "Keep the name", result: "Nothing else changes; callers keep working.", recommended: true },
      { label: "Rename to publish.ts", result: "3 callers and the CI job change in the next Assignment." },
    ],
  },
} as const satisfies ReportFields;

// Keep markup-shaped input out of the screenshot fixture so it can be compared with the other carrier.
const literal = '<em data-report-literal>plain **text**</em>';
const plainFields = {
  lead: `Literal lead: ${literal}`,
  how: `Literal how: ${literal}`,
  changed: { lines: [`+ ${literal}`], files: [`${literal}.txt`] },
  picture: { type: "code", lines: [`Literal picture: ${literal}`] },
  verified: [{ command: `echo ${literal}`, output: [`Literal output: ${literal}`] }],
  next: { question: `Literal question: ${literal}`, options: [{ label: `Option ${literal}`, result: `Result ${literal}` }] },
  divergence: `Literal divergence: ${literal}`,
} as const satisfies ReportFields;
const textOnly = `Text-only Report: ${literal}`;

let browser: Browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

function part(report: Locator, name: keyof ReportFields): Locator {
  return report.locator(`.report-show-me [data-report-part="${name}"]`);
}

async function assertVisibleText(container: Locator, ...values: readonly string[]): Promise<void> {
  for (const value of values) {
    assert.ok(await container.getByText(value, { exact: true }).first().isVisible(), `visible report text: ${value}`);
  }
}

async function assertFitsHorizontally(report: Locator): Promise<void> {
  const overflow = await report.evaluate((card) => {
    const width = document.documentElement.clientWidth;
    const spills: string[] = [];
    for (let node: Element | null = card; node !== null; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth) spills.push(`${node.tagName}.${node.className}: ${node.scrollWidth} > ${node.clientWidth}`);
    }
    const { left, right } = card.getBoundingClientRect();
    for (const node of [card, ...card.querySelectorAll("*")]) {
      const box = node.getBoundingClientRect();
      if (box.width === 0) continue;
      if (box.left < Math.max(0, left) - 1 || box.right > Math.min(width, right) + 1 || (node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1)) {
        spills.push(`${node.tagName}: ${node.textContent?.trim().slice(0, 80)}`);
      }
    }
    return spills;
  });
  assert.deepEqual(overflow, [], "no sideways overflow in the transcript or report");
}

async function exportScreenshots(t: TestContext, page: Page, report: Locator, kind: string, viewport: Viewport): Promise<void> {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (!dir) return;
  const visibleBottom = () => report.evaluate((card) => {
    card.scrollIntoView({ block: "start", behavior: "instant" });
    return Math.ceil(card.getBoundingClientRect().bottom - card.closest(".conv-scroller")!.getBoundingClientRect().bottom);
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // The transcript opens at its end. Align the report's start instead, without changing the layout or zoom.
  const below = await visibleBottom();
  if (below > 1) t.diagnostic(`${below} px of the report are below the visible transcript at ${viewport.width}×${viewport.height}; scroll to read the rest.`);
  const name = `fields-${kind}-${viewport.width}`;
  await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
  await page.setViewportSize({ width: viewport.width, height: viewport === PHONE ? 2600 : 2000 });
  await page.evaluate(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    return promise;
  });
  assert.ok(await visibleBottom() <= 1, "full-height capture includes the report's end");
  await page.screenshot({ path: join(dir, `${name}-full.png`), animations: "disabled", scale: "css" });
}

const viewports: readonly Viewport[] = [{ width: 1440, height: 900 }, PHONE];
for (const viewport of viewports) {
  test(`${viewport.width} wide: completion report shows what was done without a choice`, async (t) => {
    // Use the Ticket view so the same report row can be compared at both widths with the Ticket title in frame.
    const server = await startConsole({
      tickets: [{ ticketId: "T7", title: completeTitle, status: "completed", updatedAt: at }],
      entries: {
        T7: [{ id: "t7.1", at, kind: "report", text: `[report ticket T7] state: ready; reply in thread fake-thread-T7\n${summary}`, reportFields: completeFields }],
      },
    });
    t.after(() => server.close());
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T7`, viewport, { colorScheme: "light", reducedMotion: "reduce" });
    try {
      const report = page.locator('.conv[data-view="ticket:T7"] .report');
      await report.locator(".report-show-me").waitFor();
      await page.getByRole(viewport === PHONE ? "heading" : "tab", { name: completeTitle, exact: true }).waitFor();
      await assertVisibleText(report, "완료 보고", completeFields.lead);
      assert.equal(await report.getByText(summary, { exact: true }).count(), 0);
      assert.equal(await report.locator(".chip-blocked, .chip-attention").count(), 0);
      assert.equal(await part(report, "next").count(), 0);
      assert.deepEqual(
        await report.locator(".report-show-me [data-report-part]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-report-part"))),
        ["lead", "how", "changed", "picture", "verified", "divergence"],
      );
      await assertVisibleText(part(report, "how"), completeFields.how);
      const changed = part(report, "changed");
      await assertVisibleText(changed, ...completeFields.changed.files);
      assert.deepEqual(await changed.locator(".report-line").allTextContents(), completeFields.changed.lines);
      const picture = part(report, "picture");
      await assertVisibleText(picture, ...completeFields.picture.actors, ...completeFields.picture.messages.map((message) => message.label));
      assert.deepEqual(await picture.locator(".report-msg-from").allTextContents(), completeFields.picture.messages.map((message) => message.from));
      assert.deepEqual(await picture.locator(".report-msg-to").allTextContents(), completeFields.picture.messages.map((message) => message.to));
      await assertVisibleText(part(report, "verified"), ...completeFields.verified.flatMap(({ command, output }) => [`$ ${command}`, ...output]));
      await assertVisibleText(part(report, "divergence"), completeFields.divergence);
      await assertFitsHorizontally(report);
      await exportScreenshots(t, page, report, "complete", viewport);
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: Blocked report asks for a choice without answering controls`, async (t) => {
    const server = await startConsole({
      tickets: [{ ticketId: "T9", title: choiceTitle, status: "blocked", updatedAt: at }],
      entries: {
        T9: [{
          id: "t9.1", at, kind: "report", reportFields: choiceFields,
          text: `[report ticket T9] state: blocked; reply in thread fake-thread-T9\nBlocked: left-pad is unmaintained; keep the pin or replace it?\n${questionLine}`,
        }],
      },
    });
    t.after(() => server.close());
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T9`, viewport, { colorScheme: "light", reducedMotion: "reduce" });
    try {
      const report = page.locator('.conv[data-view="ticket:T9"] .report');
      await report.locator(".report-show-me").waitFor();
      await page.getByRole(viewport === PHONE ? "heading" : "tab", { name: choiceTitle, exact: true }).waitFor();
      await assertVisibleText(report, "Blocked · 답이 필요합니다", questionLine, choiceFields.lead, choiceFields.how);
      assert.equal(await report.evaluate((card) => getComputedStyle(card).borderLeftColor === getComputedStyle(card.querySelector(".chip-blocked")!).color), true, "Blocked accent matches the Blocked chip");
      assert.deepEqual(await part(report, "picture").locator(".report-line").allTextContents(), choiceFields.picture.lines);
      const next = part(report, "next");
      assert.ok(await next.evaluate((section) => section.nextElementSibling?.getAttribute("data-report-part") === "how"), "choice is shown before supporting details");
      const [keep, replace] = choiceFields.next.options;
      await assertVisibleText(next, choiceFields.next.question);
      await assertVisibleText(next.getByRole("listitem").filter({ hasText: keep.label }), keep.label, keep.result);
      await assertVisibleText(next.getByRole("listitem").filter({ hasText: replace.label }), replace.label, replace.result, "권장", ...replace.preview.lines);
      assert.equal(await next.getByText("권장", { exact: true }).count(), 1);
      assert.equal(await next.locator('button, a[href], input, select, textarea, [contenteditable], [tabindex], [role="button"], [role="link"], [role="option"], [role="radio"]').count(), 0, "next choices have no answering controls");
      await assertFitsHorizontally(report);
      await exportScreenshots(t, page, report, "choice", viewport);
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: Attention report carries on with the recommended option`, async (t) => {
    const server = await startConsole({
      tickets: [{ ticketId: "T10", title: attentionTitle, status: "attention", updatedAt: at }],
      entries: {
        T10: [{
          id: "t10.1", at, kind: "report", reportFields: attentionFields,
          text: `[report ticket T10] state: progress; reply in thread fake-thread-T10\nGoing ahead with the recommended option; tell me if you want the other one.\n${attentionLine}`,
        }],
      },
    });
    t.after(() => server.close());
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T10`, viewport, { colorScheme: "light", reducedMotion: "reduce" });
    try {
      const report = page.locator('.conv[data-view="ticket:T10"] .report');
      await report.locator(".report-show-me").waitFor();
      await page.getByRole(viewport === PHONE ? "heading" : "tab", { name: attentionTitle, exact: true }).waitFor();
      await assertVisibleText(report, "Attention · 추천안으로 진행 중", attentionLine, attentionFields.lead, attentionFields.how);
      assert.equal(await report.evaluate((card) => {
        const warn = getComputedStyle(card).getPropertyValue("--warn").trim();
        const amber = new Option().style;
        amber.color = warn;
        const chip = card.querySelector(".chip-attention");
        return chip !== null && getComputedStyle(card).borderLeftColor === getComputedStyle(chip).color && getComputedStyle(chip).color === amber.color;
      }), true, "Attention uses the Console warning tone");
      const next = part(report, "next");
      const [keep, rename] = attentionFields.next.options;
      await assertVisibleText(next, attentionQuestion);
      await assertVisibleText(next.getByRole("listitem").filter({ hasText: keep.label }), keep.label, keep.result, "권장");
      await assertVisibleText(next.getByRole("listitem").filter({ hasText: rename.label }), rename.label, rename.result);
      assert.equal(await next.getByText("권장", { exact: true }).count(), 1);
      await assertFitsHorizontally(report);
      await exportScreenshots(t, page, report, "attention", viewport);
    } finally {
      await context.close();
    }
  });
}

test("Completion report keeps evidence and withdrawals when a lead replaces its summary", async (t) => {
  const evidence = "evidence: npm test: 128 pass, 0 fail";
  const withdrawal = "question q0 withdrawn: The retry is no longer needed.";
  const server = await startConsole({
    tickets: [{ ticketId: "T7", title: completeTitle, status: "completed", updatedAt: at }],
    entries: {
      T7: [
        { id: "t7.1", at, kind: "report", text: `[report ticket T7] state: ready; reply in thread fake-thread-T7\n${summary}\n${evidence}`, reportFields: { lead: completeFields.lead } },
        { id: "t7.2", at, kind: "report", text: `[report ticket T7] state: ready; reply in thread fake-thread-T7\n${withdrawal}`, reportFields: { lead: "No retry needed." } },
      ],
    },
  });
  t.after(() => server.close());
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T7`, PHONE);
  try {
    const reports = page.locator('.conv[data-view="ticket:T7"] .report');
    const verified = reports.filter({ hasText: completeFields.lead });
    const withdrawn = reports.filter({ hasText: "No retry needed." });
    await part(verified, "lead").waitFor();
    await part(withdrawn, "lead").waitFor();
    await assertVisibleText(verified, evidence);
    assert.equal(await verified.getByText(summary, { exact: true }).count(), 0);
    await assertVisibleText(withdrawn, withdrawal);
  } finally {
    await context.close();
  }
});

test("Report data and older text-only Reports display markup as literal text", async (t) => {
  const server = await startConsole({
    tickets: [{ ticketId: "T8", title: "Render report data as text", status: "completed", updatedAt: at }],
    entries: {
      T8: [
        { id: "t8.1", at, kind: "report", text: `[report ticket T8] state: progress; reply in thread fake-thread-T8\n${textOnly}` },
        { id: "t8.2", at, kind: "report", text: `[report ticket T8] state: progress; reply in thread fake-thread-T8\nLiteral report data.\nquestion q2 (blocking): ${literal}\nquestion q1 withdrawn: ${literal}\nevidence: ${literal}`, reportFields: plainFields },
      ],
    },
  });
  t.after(() => server.close());
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T8`, PHONE, { colorScheme: "light" });
  try {
    const reports = page.locator('.conv[data-view="ticket:T8"] .report');
    const structured = reports.filter({ has: page.locator(".report-show-me") });
    await structured.waitFor();
    const lead = part(structured, "lead");
    assert.ok(await lead.isVisible());
    assert.equal(await lead.textContent(), plainFields.lead);
    await assertVisibleText(structured, "Blocked · 답이 필요합니다");
    assert.equal(await structured.locator(".report-text").textContent(), `question q2 (blocking): ${literal}\nquestion q1 withdrawn: ${literal}\nevidence: ${literal}`);
    await assertVisibleText(structured, plainFields.how, ...plainFields.changed.lines, ...plainFields.changed.files, ...plainFields.picture.lines);
    await assertVisibleText(structured, ...plainFields.verified.flatMap(({ command, output }) => [`$ ${command}`, ...output]));
    await assertVisibleText(structured, plainFields.next.question, ...plainFields.next.options.flatMap(({ label, result }) => [label, result]), plainFields.divergence);
    assert.equal(await reports.locator("[data-report-literal], strong").count(), 0, "the browser did not parse the fixture as markup");
    const legacy = reports.filter({ hasText: textOnly });
    await assertVisibleText(legacy, textOnly);
    assert.equal(await legacy.locator(".report-show-me").count(), 0);
  } finally {
    await context.close();
  }
});
