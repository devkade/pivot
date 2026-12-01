import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import type { ReportFields } from "@pivot/extension-api";
import type { Browser, Locator, Page } from "playwright-core";
import { launchBrowser, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";

const at = 1_790_000_000_000;
const title = "Fix the flaky build";
const summary = "Ready: the build passes again; the lockfile pins left-pad 1.3.0.";
const fields = {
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
  next: {
    question: "Keep the pin, or move off left-pad?",
    options: [
      { label: "Keep the pin", result: "Done now; the pin needs a bump when 1.3.x moves.", recommended: true },
      {
        label: "Replace left-pad with String.prototype.padStart",
        result: "One more Assignment, ~6 files change.",
        preview: { type: "diff", lines: ['- import leftPad from "left-pad"', "+ const pad = (s, n) => s.padStart(n)"] },
      },
    ],
  },
  divergence: "Added scripts/check-lock.ts, which the brief did not ask for, so CI catches a removed pin next time.",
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
    for (const node of [card, ...card.querySelectorAll(".report-show-me, .report-show-me *")]) {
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

async function exportScreenshot(t: TestContext, page: Page, report: Locator, viewport: Viewport): Promise<void> {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (!dir) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // The transcript opens at its end. Align the report's start instead, without changing the layout or zoom.
  const below = await report.evaluate((card) => {
    card.scrollIntoView({ block: "start", behavior: "instant" });
    const scroller = card.closest(".conv-scroller")!;
    return Math.ceil(card.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom);
  });
  if (below > 1) t.diagnostic(`${below} px of the report are below the visible transcript at ${viewport.width}×${viewport.height}; scroll to read the rest.`);
  await page.screenshot({ path: join(dir, `fields-${viewport.width}.png`), animations: "disabled", scale: "css" });
}

const viewports: readonly Viewport[] = [{ width: 1440, height: 900 }, PHONE];
for (const viewport of viewports) {
  test(`${viewport.width} wide: all Report fields render in order and next choices are display-only`, async (t) => {
    // Use the Ticket view so the same report row can be compared at both widths with the Ticket title in frame.
    const server = await startConsole({
      tickets: [{ ticketId: "T7", title, status: "completed", updatedAt: at }],
      entries: {
        T7: [{ id: "t7.1", at, kind: "report", text: `[report ticket T7] state: ready; reply in thread fake-thread-T7\n${summary}`, reportFields: fields }],
      },
    });
    t.after(() => server.close());
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T7`, viewport, { colorScheme: "light", reducedMotion: "reduce" });
    try {
      const report = page.locator('.conv[data-view="ticket:T7"] .report');
      await report.locator(".report-show-me").waitFor();
      await page.getByRole(viewport === PHONE ? "heading" : "tab", { name: title, exact: true }).waitFor();
      await assertVisibleText(report, "Ready");
      assert.deepEqual(
        await report.locator(".report-show-me [data-report-part]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-report-part"))),
        ["lead", "how", "changed", "picture", "verified", "next", "divergence"],
      );
      const lead = part(report, "lead");
      assert.ok(await lead.isVisible());
      assert.equal(await lead.textContent(), fields.lead);
      await assertVisibleText(part(report, "how"), fields.how);
      const changed = part(report, "changed");
      await assertVisibleText(changed, ...fields.changed.lines.map((line) => line.trimStart()), ...fields.changed.files);
      assert.deepEqual(await changed.locator(".report-line").allTextContents(), fields.changed.lines);
      const picture = part(report, "picture");
      await assertVisibleText(picture, ...fields.picture.actors, ...fields.picture.messages.map((message) => message.label));
      assert.deepEqual(await picture.locator(".report-msg-from").allTextContents(), fields.picture.messages.map((message) => message.from));
      assert.deepEqual(await picture.locator(".report-msg-to").allTextContents(), fields.picture.messages.map((message) => message.to));
      await assertVisibleText(part(report, "verified"), ...fields.verified.flatMap(({ command, output }) => [`$ ${command}`, ...output]));
      const next = part(report, "next");
      const [keep, replace] = fields.next.options;
      await assertVisibleText(next, fields.next.question);
      const kept = next.getByRole("listitem").filter({ hasText: keep.label });
      const replaced = next.getByRole("listitem").filter({ hasText: replace.label });
      await assertVisibleText(kept, keep.label, keep.result, "권장");
      await assertVisibleText(replaced, replace.label, replace.result, ...replace.preview.lines);
      assert.equal(await next.getByText("권장", { exact: true }).count(), 1);
      assert.equal(await next.locator('button, a[href], input, select, textarea, [contenteditable], [tabindex], [role="button"], [role="link"], [role="option"], [role="radio"]').count(), 0, "next choices have no answering controls");
      await assertVisibleText(part(report, "divergence"), fields.divergence);
      await assertFitsHorizontally(report);
      await exportScreenshot(t, page, report, viewport);
    } finally {
      await context.close();
    }
  });
}

test("Report data and older text-only Reports display markup as literal text", async (t) => {
  const server = await startConsole({
    tickets: [{ ticketId: "T8", title: "Render report data as text", status: "completed", updatedAt: at }],
    entries: {
      T8: [
        { id: "t8.1", at, kind: "report", text: `[report ticket T8] state: progress; reply in thread fake-thread-T8\n${textOnly}` },
        { id: "t8.2", at, kind: "report", text: "[report ticket T8] state: ready; reply in thread fake-thread-T8\nLiteral report data.", reportFields: plainFields },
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
