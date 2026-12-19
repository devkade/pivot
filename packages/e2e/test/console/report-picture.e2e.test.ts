// A Report's pictures in the built page against the real host: diagrams and charts drawn, tables wide enough to need the
// scroll cue at phone width, a Mermaid fence drawn instead of shown as code, and a file opened in a frame that runs no
// script. The core is the console fake that serves the entries; the page, host routes and files are real.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Frame, Page } from "playwright-core";
import type { PartialAnswer } from "@pivot/core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";
import { DESKTOP_RULES, measureLook, PHONE_RULES } from "./look.ts";

const AT = 1_790_000_000_000;
const TICKET = ".conv[data-view='ticket:T1']";

let browser: Browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

/** What a document's image reports in its frame: an image the policy blocked is complete with no natural width. */
const drawnIn = (frame: Frame): Promise<{ readonly complete: boolean; readonly natural: number } | null> =>
  frame.evaluate(async () => {
    const element = document.querySelector("img");
    if (element === null) return null;
    if (!element.complete) {
      await new Promise((done) => {
        element.addEventListener("load", done, { once: true });
        element.addEventListener("error", done, { once: true });
      });
    }
    return { complete: element.complete, natural: element.naturalWidth };
  });

const columns = ["step", "owner", "state", "started", "ended", "duration", "exit", "notes"].map((name) => `${name}`);
const table = { type: "table", columns, rows: [columns.map((_, index) => index === 0 ? '[PR](https://example.org/pr/1) https://example.org/bare `file.ts` **fixed** <img src=x onerror="window.__injected=1"> [unsafe](javascript:alert%281%29)' : `cell ${index + 1}`)] };
const sequence = { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix the build" }, { from: "executor", to: "person", label: "ready" }] };
const chart = {
  type: "chart",
  variant: "bar",
  title: "Runs per day",
  yLabel: "runs",
  yUnit: "count",
  categories: ["Mon", "Tue"],
  series: [
    { name: "pass", values: [3.25, 5] },
    { name: "fail", values: [1, 0.004] },
  ],
};
const scatter = {
  type: "chart",
  variant: "scatter",
  title: "Latency",
  xLabel: "seconds",
  yLabel: "errors",
  series: [{ name: "run", points: [{ x: 1.234, y: 0.004 }, { x: 2.5, y: 3.75 }] }],
};
// A graph is drawn at a fixed width, so its card is often wider than the drawing: the drawing is centred in it, and a
// box's label and the arrows that meet it are centred on the box.
const structure = {
  type: "structure",
  nodes: [
    { id: "person", label: "person" },
    { id: "main", label: "Main", group: "instance" },
    { id: "core", label: "core", group: "instance" },
    { id: "db", label: "sqlite" },
    { id: "executor", label: "Executor" },
  ],
  edges: [
    { from: "person", to: "main", label: "asks" },
    { from: "main", to: "core", label: "spawns" },
    { from: "core", to: "db", label: "writes" },
    { from: "db", to: "core", label: "reads" },
    { from: "core", to: "core", label: "retries" },
    { from: "core", to: "executor", label: "hands off" },
  ],
};
// A diagram wider than any card, like the one the owner saw cropped (#392).
const mermaid = [
  "flowchart LR",
  '  subgraph exec["Executor 대화 · 티켓마다 하나"]',
  '    model["Executor 모델"] -->|report / progress 를| core["core report"]',
  "  end",
  '  subgraph verify["검증"]',
  '    state["state"] --> text["text"] --> evidence["evidence"] --> picture["picture"] --> parts["parts"] --> interview["interview"]',
  "  end",
  "  core --> state",
].join("\n");

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (dir === undefined) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
}

const viewports: readonly { viewport: Viewport; name: string }[] = [
  { viewport: { width: 1440, height: 900 }, name: "desktop" },
  { viewport: PHONE, name: "phone" },
];

for (const { viewport, name } of viewports) {
  test(`${viewport.width} wide: a Report draws its structured pictures and compact table rows`, async () => {
    const server = await startConsole({
      tickets: [{ ticketId: "T1", title: "Draw the report", status: "working", updatedAt: AT }],
      entries: {
        T1: [
          {
            id: "r1",
            at: AT,
            kind: "report",
            text: "[report ticket T1] state: ready; reply in thread fake\nstatus: working\ntitle: Draw the report\nthreads: start fake",
            report: { state: "ready", text: "The build passes.", ticketId: "T1", picture: sequence },
          },
          { id: "r2", at: AT + 1, kind: "report", text: "Report: table.", report: { state: "ready", text: "Steps:", ticketId: "T1", picture: table } },
          { id: "r3", at: AT + 2, kind: "report", text: "Report: chart.", report: { state: "ready", text: "Runs:", ticketId: "T1", picture: chart } },
          { id: "r4", at: AT + 3, kind: "assistant", text: ["```mermaid", mermaid, "```"].join("\n") },
          { id: "r5", at: AT + 4, kind: "report", text: "Report: unknown.", report: { state: "ready", text: "An unknown picture keeps this summary.", ticketId: "T1", picture: { type: "gantt", lines: ["x"] } } },
          { id: "r6", at: AT + 5, kind: "report", text: "Report: broken mermaid.", report: { state: "ready", text: "A broken diagram keeps this summary.", ticketId: "T1", picture: { type: "mermaid", source: "flowchart LR\n  A -->" } } },
          { id: "r7", at: AT + 6, kind: "report", text: "Report: scatter.", report: { state: "ready", text: "Latency:", ticketId: "T1", picture: scatter } },
        ],
      },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        await page.waitForSelector(`${TICKET} .report-picture[data-picture="sequence"] svg`);
        const sequenceText = (await page.textContent(`${TICKET} .report-picture[data-picture="sequence"]`)) ?? "";
        assert.match(sequenceText, /person/);
        assert.match(sequenceText, /fix the build/);
        await page.locator(`${TICKET} .report-picture[data-picture="sequence"]`).scrollIntoViewIfNeeded();
        await shot(page, `sequence-${name}`);
        await page.click(`${TICKET} .report-picture[data-picture="sequence"] .picture-toggle`);
        const lines = await page.waitForSelector(`${TICKET} .report-picture[data-picture="sequence"] .picture-lines`);
        assert.match((await lines.textContent()) ?? "", /person → executor: fix the build/, "the text form is the same data");

        const bar = `${TICKET} .row.report[data-row-key="r3"] .report-picture[data-picture="chart"]`;
        const chartSvg = await page.waitForSelector(`${bar} svg`);
        assert.ok(await chartSvg.isVisible());
        assert.match((await page.textContent(bar)) ?? "", /Runs per day/);
        await page.locator(bar).scrollIntoViewIfNeeded();
        await shot(page, `chart-${name}`);
        const checkToggle = async (label: string) => {
          const toggle = page.locator(bar).getByRole("button", { name: label });
          const size = await toggle.evaluate((button) => {
            const range = document.createRange();
            range.selectNodeContents(button);
            return { lines: new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size, width: button.clientWidth, content: button.scrollWidth, height: button.clientHeight, text: button.scrollHeight };
          });
          assert.ok(size.lines === 1 && size.content <= size.width && size.text <= size.height, label + JSON.stringify(size));
        };
        await checkToggle("표로 보기");
        await page.locator(`${bar} .diagramwrap`).click();
        const chartViewer = page.locator(".diagram-zoom");
        await chartViewer.waitFor();
        const chartCopy = await page.locator(".diagram-zoom-art svg").boundingBox();
        assert.ok(chartCopy !== null && chartCopy.width > 0 && chartCopy.height > 0, "the chart's copy is drawn in the viewer");
        assert.deepEqual(await page.evaluate(() => {
          const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
          return ids.filter((id, index) => ids.indexOf(id) !== index);
        }), [], "the chart's copy keeps its marker ids to itself");
        await shot(page, `chart-viewer-${name}`);
        await page.click(".diagram-zoom-close");
        await chartViewer.waitFor({ state: "detached" });
        await page.click(`${bar} .picture-toggle`);
        await page.waitForSelector(`${bar} .tablewrap table`);
        await checkToggle("차트로 보기");
        const chartRows = page.locator(`${bar} .tablewrap tbody tr`);
        assert.equal(await chartRows.count(), 2, "the table view lists every category");
        const monday = chartRows.nth(0).locator("td");
        assert.equal(await monday.nth(1).textContent(), "3.25", "a decimal value keeps its precision in the table");
        assert.equal(await monday.nth(2).textContent(), "1");
        const tuesday = chartRows.nth(1).locator("td");
        assert.equal(await tuesday.nth(0).textContent(), "Tue");
        assert.equal(await tuesday.nth(1).textContent(), "5");
        assert.equal(await tuesday.nth(2).textContent(), "0.004", "a small value is not rounded to 0.00");
        await shot(page, `chart-table-${name}`);

        const scatterPicture = `${TICKET} .row.report[data-row-key="r7"] .report-picture[data-picture="chart"]`;
        await page.waitForSelector(`${scatterPicture} svg`);
        await page.click(`${scatterPicture} .picture-toggle`);
        await page.waitForSelector(`${scatterPicture} .tablewrap table`);
        const scatterRows = page.locator(`${scatterPicture} .tablewrap tbody tr`);
        assert.equal(await scatterRows.count(), 2);
        const firstPoint = scatterRows.nth(0).locator("td");
        assert.equal(await firstPoint.nth(0).textContent(), "1.234", "a scatter table keeps x's precision");
        assert.equal(await firstPoint.nth(2).textContent(), "0.004", "and y's precision");
        const secondPoint = scatterRows.nth(1).locator("td");
        assert.equal(await secondPoint.nth(0).textContent(), "2.5");
        assert.equal(await secondPoint.nth(2).textContent(), "3.75");

        const diagram = await page.waitForSelector(`${TICKET} .prose .diagramwrap svg`);
        assert.ok(await diagram.isVisible(), "a Mermaid fence is drawn, not only marked");
        const fitted = await page.locator(`${TICKET} .prose .diagramwrap`).first().evaluate((wrap) => {
          const drawn = wrap.querySelector("svg");
          return drawn === null ? undefined : { card: wrap.clientWidth, whole: drawn.getBoundingClientRect().width };
        });
        assert.ok(fitted !== undefined, "the Mermaid is drawn inside its wrapper");
        assert.ok(fitted.whole <= fitted.card + 0.5, `the whole diagram fits the card (${fitted.whole} <= ${fitted.card})`);
        const label = await page.evaluate((conv) => {
          const block = document.querySelector(`${conv} .prose .code-block[data-diagram="mermaid"]`);
          const lang = block?.querySelector(".code-lang");
          const drawn = block?.querySelector(".diagramwrap svg");
          if (lang === null || lang === undefined || drawn === null || drawn === undefined) return undefined;
          return { labelBottom: lang.getBoundingClientRect().bottom, drawingTop: drawn.getBoundingClientRect().top };
        }, TICKET);
        assert.ok(label !== undefined, "the fence has its language label and drawing");
        assert.ok(label.labelBottom <= label.drawingTop, `the language label keeps its own row above the drawing (${label.labelBottom} <= ${label.drawingTop})`);
        assert.equal(await page.locator(".diagram-hint").count(), 0, "the text hint is gone");
        const openIcon = page.locator(`${TICKET} .prose .diagramwrap .diagram-open`).first();
        assert.equal(await openIcon.evaluate((element) => getComputedStyle(element).opacity), viewport.width <= 720 ? "1" : "0", "the open icon waits for hover on a wide screen and stays on a phone");
        await page.locator(`${TICKET} .prose .diagramwrap`).first().hover();
        await page.waitForFunction(() => {
          const icon = document.querySelector(".prose .diagramwrap .diagram-open");
          return icon !== null && getComputedStyle(icon).opacity === "1";
        });

        const percent = async (): Promise<number> => Number.parseInt((await page.textContent(".diagram-zoom-scale")) ?? "0", 10);
        await page.locator(`${TICKET} .prose .diagramwrap`).first().click();
        const viewer = page.locator(".diagram-zoom");
        await viewer.waitFor();
        assert.equal(await viewer.getAttribute("aria-modal"), "true", "the viewer is a modal dialog");
        assert.equal(await page.locator(".diagram-zoom-bar").count(), 0, "the text button row is gone");
        assert.ok(await page.locator(".diagram-zoom-dock").isVisible(), "the bottom pill holds the viewer's chrome");
        assert.ok(await page.locator(".diagram-zoom-close").isVisible(), "the close sits at the top right");
        await page.waitForSelector("#app[inert]");
        await page.keyboard.press("ControlOrMeta+KeyK");
        assert.equal(await page.isVisible(".command-palette"), false, "a global shortcut does not open the palette over the viewer");
        await page.keyboard.press("Shift+Tab");
        assert.ok(await page.evaluate(() => document.activeElement?.closest(".diagram-zoom") !== null), "Shift+Tab stays in the viewer");
        assert.deepEqual(await page.evaluate(() => {
          const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
          return ids.filter((id, index) => ids.indexOf(id) !== index);
        }), [], "the viewer's copy renames every id instead of duplicating the card's");
        await shot(page, `mermaid-viewer-${name}`);
        const fittedPercent = await percent();
        await viewer.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "+", code: "Digit1", bubbles: true, cancelable: true })));
        await page.waitForFunction(() => document.querySelector(".diagram-zoom-scale")?.textContent === "100%");
        assert.equal(await percent(), 100, "Digit1 shows actual size even when its unshifted character is +");
        await viewer.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "à", code: "Digit0", bubbles: true, cancelable: true })));
        await page.waitForFunction((expected) => Number.parseInt(document.querySelector(".diagram-zoom-scale")?.textContent ?? "0", 10) === expected, fittedPercent);
        await page.keyboard.press("Equal");
        assert.ok((await percent()) > fittedPercent, "+ zooms the viewer");
        const beforeArrow = await page.locator(".diagram-zoom-art").boundingBox();
        await page.keyboard.press("ArrowRight");
        const afterArrow = await page.locator(".diagram-zoom-art").boundingBox();
        assert.ok(Math.abs((afterArrow?.x ?? 0) - (beforeArrow?.x ?? 0) - 48) < 1, "an arrow key pans the drawing in the viewer");
        await page.click(".diagram-zoom-in");
        const zoomedPercent = await percent();
        assert.ok(zoomedPercent > fittedPercent, `확대 raises the scale (${fittedPercent}% -> ${zoomedPercent}%)`);
        const stage = page.locator(".diagram-zoom-stage");
        const stageBox = await stage.boundingBox();
        assert.ok(stageBox !== null, "the stage has a box");
        await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
        await page.mouse.wheel(0, -200);
        assert.ok((await percent()) > zoomedPercent, "the wheel zooms the drawing");

        const art = page.locator(".diagram-zoom-art");
        const beforePan = await art.boundingBox();
        assert.ok(beforePan !== null, "the drawing has a box");
        const cx = stageBox.x + stageBox.width / 2;
        const cy = stageBox.y + stageBox.height / 2;
        await page.mouse.down();
        await page.mouse.move(cx - 80, cy - 40, { steps: 4 });
        await page.waitForFunction(() => {
          const dock = document.querySelector(".diagram-zoom-dock");
          return dock !== null && getComputedStyle(dock).opacity === "0";
        });
        await page.mouse.up();
        await page.waitForFunction(() => {
          const dock = document.querySelector(".diagram-zoom-dock");
          return dock !== null && getComputedStyle(dock).opacity === "1";
        });
        const afterPan = await art.boundingBox();
        assert.ok(afterPan !== null, "the drawing keeps a box");
        assert.ok(Math.abs(afterPan.x - (beforePan.x - 80)) < 2, `a drag moves the drawing sideways (${beforePan.x} -> ${afterPan.x})`);
        assert.ok(Math.abs(afterPan.y - (beforePan.y - 40)) < 2, `and vertically (${beforePan.y} -> ${afterPan.y})`);
        await shot(page, `mermaid-zoom-${name}`);

        await page.keyboard.press("Escape");
        await viewer.waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.includes("크게 보기") ?? false);
        await page.waitForSelector("#app:not([inert])");
        assert.equal(await page.getAttribute("#app", "inert"), null, "the page is no longer inert after the viewer closes");
        await page.keyboard.press("Enter");
        await viewer.waitFor();
        await page.click(".diagram-zoom-close");
        await viewer.waitFor({ state: "detached" });

        const mobile = `${TICKET} .row.report[data-row-key="r1"]`;
        const card = (await page.textContent(mobile)) ?? "";
        assert.doesNotMatch(card, /status:|title:|threads:/, "Main's relay lines stay out of the rendered Report");
        assert.match(card, /The build passes\./);

        await page.waitForSelector(`${TICKET} .diagram-failed`);
        const broken = page.locator(`${TICKET} .row.report`).filter({ has: page.locator(".diagram-failed") });
        assert.match((await broken.textContent()) ?? "", /A broken diagram keeps this summary\./, "an invalid Mermaid keeps the Report's summary");
        assert.match((await broken.textContent()) ?? "", /flowchart LR/, "and shows its source");
        const strays = await page.evaluate(() => ({
          nodes: [...document.body.children].filter((element) => element.id.startsWith("dpivot-mermaid-")).map((element) => element.id),
          errors: (document.body.textContent?.match(/Syntax error in text/g) ?? []).length,
        }));
        assert.deepEqual(strays.nodes, [], "a broken Mermaid leaves no temporary element in the page body");
        assert.equal(strays.errors, 0, "and no Mermaid error diagram");

        await page.waitForSelector(`${TICKET} .row.report:has-text("An unknown picture keeps this summary.")`);
        assert.equal(await page.locator(`${TICKET} .report-picture[data-picture="gantt"]`).count(), 0, "an unknown picture draws nothing and hides nothing");

        const table = `${TICKET} .report-picture[data-picture="table"]`;
        await page.waitForSelector(`${table} .tablewrap table`);
        assert.deepEqual(await page.locator(`${table} a`).evaluateAll((links) => links.map((link) => link.getAttribute("href"))), ["https://example.org/pr/1", "https://example.org/bare"]);
        assert.equal(await page.locator(`${table} img, ${table} script`).count(), 0);
        assert.equal(await page.locator(`${table} code`).first().textContent(), "file.ts");
        assert.equal(await page.locator(`${table} strong`).first().textContent(), "fixed");
        const measured = await page.evaluate((selector) => {
          const wrap = document.querySelector(`${selector} .tablewrap`);
          const picture = document.querySelector(selector);
          return {
            overflow: wrap === null ? "" : getComputedStyle(wrap).overflowX,
            scroll: wrap?.scrollWidth ?? 0,
            client: wrap?.clientWidth ?? 0,
            hint: picture?.querySelector(".table-hint")?.textContent ?? "",
          };
        }, table);
        if (viewport.width === PHONE.width) {
          assert.equal(measured.overflow, "visible");
          assert.ok(measured.scroll <= measured.client + 1, "the compact cards do not scroll sideways");
          assert.equal(await page.locator(`${table} .table-cell-label`).first().isVisible(), true);
        }
        await page.locator(table).scrollIntoViewIfNeeded();
        await shot(page, `table-${name}`);

        await page.locator(`${TICKET} .prose .diagramwrap`).first().scrollIntoViewIfNeeded();
        await shot(page, `mermaid-${name}`);
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
    }
  });
}

test("a file picture opens an HTML report in a frame with no scripts, and refuses a path that climbs out", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-report-file-"));
  const workingDir = join(root, "ticket");
  await mkdir(workingDir);
  await writeFile(join(workingDir, "report.html"), '<!doctype html><html><body><h1>report body</h1><script>window.__ran = 1</script></body></html>');
  await writeFile(join(workingDir, "notes.md"), "# Notes\n\n- one\n- two\n");
  await writeFile(join(workingDir, "shot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  await writeFile(join(root, "secret.html"), "<h1>outside</h1>");
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Open its report", status: "working", updatedAt: AT, workingDir }],
    entries: {
      T1: [{ id: "start", at: AT - 1, kind: "user", text: "open the report" }],
    },
  });
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
    try {
      const markdownReads: string[] = [];
      page.on("request", (request) => { if (request.url().includes("/file?path=notes.md")) markdownReads.push(request.url()); });
      // The reports arrive after the shell is up: their file reads are expected to log the refusals the assertions are
      // about, and the shell's own load must stay error-free.
      server.push("T1", [
        { id: "f1", at: AT, kind: "report", text: "Report: file.", report: { state: "ready", text: "The report is in the folder.", ticketId: "T1", picture: { type: "file", path: "report.html", kind: "html" } } },
        { id: "f2", at: AT + 1, kind: "report", text: "Report: escape.", report: { state: "ready", text: "A path outside:", ticketId: "T1", picture: { type: "file", path: "../secret.html", kind: "html" } } },
        { id: "f3", at: AT + 2, kind: "report", text: "Report: image.", report: { state: "ready", text: "The screenshot:", ticketId: "T1", picture: { type: "file", path: "shot.png", kind: "image" } } },
        { id: "f4", at: AT + 3, kind: "report", text: "Report: notes.", report: { state: "ready", text: "The notes:", ticketId: "T1", picture: { type: "file", path: "notes.md", kind: "markdown" } } },
        { id: "f5", at: AT + 4, kind: "report", text: "Report: absent.", report: { state: "ready", text: "A file not written:", ticketId: "T1", picture: { type: "file", path: "missing.html", kind: "html" } } },
      ]);
      const frameElement = await page.waitForSelector(`${TICKET} .row.report[data-row-key="f1"] iframe`);
      const frame = await frameElement.contentFrame();
      assert.ok(frame !== null, "the HTML report is in a frame");
      await frame.waitForSelector("h1");
      assert.equal(await frame.evaluate(() => (window as { __ran?: number }).__ran), undefined, "the file's script did not run");
      assert.equal(await frame.evaluate(() => document.querySelector("h1")?.textContent), "report body");
      assert.equal(await frameElement.getAttribute("sandbox"), "", "the frame has an empty sandbox: no script permission");
      await page.locator(`${TICKET} .row.report[data-row-key="f1"]`).scrollIntoViewIfNeeded();
      await shot(page, "report-html-file");

      await page.waitForSelector(`${TICKET} .row.report[data-row-key="f2"] .file-missing`);
      assert.match((await page.textContent(`${TICKET} .row.report[data-row-key="f2"]`)) ?? "", /inside the Ticket's/);

      const image = await page.waitForSelector(`${TICKET} .row.report[data-row-key="f3"] .file-image`);
      assert.match(await image.evaluate((element) => (element as HTMLImageElement).src), /^data:image\/png;base64,iVBOR/);

      const documentCard = page.locator(`${TICKET} .row.report[data-row-key="f4"] .document-card`);
      await documentCard.waitFor();
      assert.equal(await page.locator(`${TICKET} .file-markdown`).count(), 0, "the Markdown body is not embedded in its Report");
      assert.equal(await documentCard.locator("a").getAttribute("href"), "#/document/T1/notes.md");
      assert.equal(markdownReads.length, 0, "a Markdown card does not fetch the document before it is opened");

      await page.waitForSelector(`${TICKET} .row.report[data-row-key="f5"] .file-missing`);
      assert.match((await page.textContent(`${TICKET} .row.report[data-row-key="f5"]`)) ?? "", /no file missing\.html/);
      await shot(page, "report-file");
      await documentCard.locator("a").click();
      await page.waitForSelector(".document-page .document-content li");
      assert.match((await page.textContent(".document-page")) ?? "", /Notes/);
      assert.match((await page.textContent(".document-page")) ?? "", /one/);
      assert.equal(await page.locator('.body-tabs [role="tab"]').count() >= 2, true, "the document opens beside the existing Ticket tab");
      await shot(page, "report-markdown-document");
      await page.reload();
      await page.waitForSelector(".document-page .document-content li");
      assert.match(page.url(), /#\/document\/T1\/notes.md$/);
      assert.equal(markdownReads.length, 2, "opening and reloading each read the document once");
      await page.goto(`${server.url}#/document/T1/report.html`);
      await page.waitForSelector('.document-page [role="alert"]');
      assert.match((await page.textContent(".document-page")) ?? "", /Markdown 문서가 아닙니다/);
      assert.equal(await page.locator(".document-page iframe").count(), 0);
      await page.goto(`${server.url}#/document/T1/missing.md`);
      await page.waitForSelector('.document-page [role="alert"]');
      assert.match((await page.textContent(".document-page")) ?? "", /no file missing\.md/);
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

// The Ticket's own directory is the boundary for a Report's file picture: a git Ticket's attachment saved there resolves
// with its path relative to that directory, a legacy worktree-relative path resolves inside the same worktree, and a
// non-git Ticket resolves the same way; a direct Report reload reads the same file again.
const ATTACHMENT_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
for (const { viewport, name } of viewports) {
  test(`${viewport.width} wide: a Report file picture resolves for git and non-git Tickets, including on direct reload`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pivot-report-attachment-"));
    const gitDir = join(root, "T1");
    const gitWorktree = join(gitDir, "pivot");
    const plainDir = join(root, "T2");
    await mkdir(join(gitDir, "shots"), { recursive: true });
    await mkdir(join(gitWorktree, ".scratch"), { recursive: true });
    await mkdir(plainDir, { recursive: true });
    const png = Buffer.from(ATTACHMENT_PNG, "base64");
    await writeFile(join(gitDir, "shots", "shot.png"), png);
    await writeFile(join(gitWorktree, ".scratch", "legacy.png"), png);
    await writeFile(join(plainDir, "shot.png"), png);
    const report = (ticketId: string, seq: number, path: string, at: number) => ({
      ticketId, seq, state: "ready", text: `Attachment ${ticketId} ${seq}`, receivedAt: at,
      picture: { type: "file", kind: "image", path },
    });
    const server = await startConsole({
      tickets: [
        { ticketId: "T1", title: "Git attachments", status: "working", updatedAt: AT, workingDir: gitWorktree, ticketDir: gitDir, worktreeDir: gitWorktree },
        { ticketId: "T2", title: "Plain attachments", status: "working", updatedAt: AT + 1, workingDir: plainDir, ticketDir: plainDir },
      ],
      entries: {
        main: [
          { id: "g1", at: AT, kind: "report", text: "Report: git.", report: report("T1", 1, "shots/shot.png", AT) },
          { id: "g2", at: AT + 1, kind: "report", text: "Report: reverse.", report: report("T1", 2, ".scratch/legacy.png", AT + 1) },
          { id: "p1", at: AT + 2, kind: "report", text: "Report: plain.", report: report("T2", 1, "shot.png", AT + 2) },
        ],
        T1: [],
        T2: [],
      },
    });
    try {
      for (const { ticketId, seq, path } of [
        { ticketId: "T1", seq: 1, path: "shots/shot.png" },
        { ticketId: "T1", seq: 2, path: ".scratch/legacy.png" },
        { ticketId: "T2", seq: 1, path: "shot.png" },
      ]) {
        const { context, page } = await openConsole(browser, `${server.url}#/report/${ticketId}/${seq}`, viewport);
        try {
          const image = async (): Promise<{ readonly alt: string; readonly width: number } | null> =>
            page.evaluate(() => {
              const element = document.querySelector(".report-page img.file-image") as HTMLImageElement | null;
              return element === null ? null : { alt: element.alt, width: element.naturalWidth };
            });
          await page.waitForSelector(".report-page img.file-image");
          const drawn = await image();
          assert.equal(drawn?.alt, path);
          assert.ok((drawn?.width ?? 0) > 0, `${ticketId} report ${seq} drew its attachment`);
          if (ticketId === "T2") {
            await page.route("**/file?path=shot.png", (route) => route.fulfill({ status: 503 }), { times: 1 });
          }
          await page.reload();
          if (ticketId === "T2") {
            const card = page.locator(".report-page .report-picture");
            await card.locator(".file-missing").waitFor();
            await shot(page, `retry-${name}`);
            const retry = card.getByRole("button", { name: "다시 시도" });
            assert.equal(await retry.isVisible(), true, "a failed attachment can be retried on its card");
            await retry.click();
          }
          await page.waitForSelector(".report-page img.file-image");
          const reloaded = await image();
          assert.equal(reloaded?.alt, path);
          assert.ok((reloaded?.width ?? 0) > 0, `${ticketId} report ${seq} redrew its attachment after reload`);
          await shot(page, `report-attachment-${ticketId}-${seq}-${name}`);
          assert.equal(await page.locator(".report-evidence-source").textContent(), "작업자 제공 · 아래 보고에서 확인");
        } finally {
          await context.close();
        }
      }
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

// A graph is drawn at a fixed width, and a card is often wider than it: the drawing is centred in the card rather than
// pinned to its left, and every box's label and the arrows meeting a box sit on the middle of it. A graph pinned to the
// left edge reads as a left-aligned drawing beside a wide empty band.
for (const { viewport, name } of viewports) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${viewport.width} wide, ${colorScheme}: a stored structure graph renders with Pele, fits its card and expands with its theme`, async () => {
      const server = await startConsole({
        tickets: [{ ticketId: "T1", title: "Draw the graph", status: "working", updatedAt: AT }],
        entries: { T1: [{ id: "start", at: AT - 1, kind: "user", text: "draw the graph" }] },
      });
      try {
        const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, { colorScheme });
        try {
          server.push("T1", [{ id: "g1", at: AT, kind: "report", text: "Report: graph.", report: { state: "ready", text: "The shape:", ticketId: "T1", picture: structure } }]);
          const card = `${TICKET} .report-picture[data-picture="structure"]`;
          await page.waitForSelector(`${card} svg.pele`);
          const placed = await page.evaluate((selector) => {
            const wrap = document.querySelector(`${selector} .diagramwrap`);
            const svg = wrap?.querySelector("svg");
            if (!wrap || !svg) return undefined;
            const box = wrap.getBoundingClientRect();
            const drawn = svg.getBoundingClientRect();
            return { left: drawn.x - box.x, right: box.right - drawn.right, width: drawn.width, available: box.width,
              nodes: svg.querySelectorAll(".pele-node").length, text: svg.textContent,
              background: getComputedStyle(svg).getPropertyValue("--pele-bg").trim() };
          }, card);
          assert.ok(placed);
          assert.ok(placed.width <= placed.available + 1, "the graph fits even a phone card");
          assert.ok(Math.abs(placed.left - placed.right) <= 1, "the graph is centred");
          assert.equal(placed.nodes, 5);
          for (const label of ["person", "Main", "core", "sqlite", "Executor", "asks", "spawns", "writes", "reads", "retries", "hands off"]) assert.ok(placed.text?.includes(label), label);
          assert.notEqual(placed.background, "", "the SVG inherits the console theme");
          await page.locator(card).scrollIntoViewIfNeeded();
          await shot(page, `structure-${name}-${colorScheme}`);
          // The viewer's copy is placed by its own size and the fit: the card's centring must not travel with it.
          await page.locator(`${card} .diagramwrap`).click();
          await page.locator(".diagram-zoom").waitFor();
          await page.click(".diagram-zoom-actual");
          await page.waitForFunction(() => document.querySelector(".diagram-zoom-scale")?.textContent === "100%");
          const copy = await page.evaluate(() => {
            const stage = document.querySelector(".diagram-zoom-stage")?.getBoundingClientRect();
            const art = document.querySelector(".diagram-zoom-art svg")?.getBoundingClientRect();
            return stage === undefined || art === undefined ? undefined : { stage: stage.width, off: art.x + art.width / 2 - (stage.x + stage.width / 2) };
          });
          assert.ok(copy !== undefined, "the viewer drew the graph's copy");
          assert.ok(Math.abs(copy.off) <= 1, `the copy is centred in the viewer, not shifted by the card's own centring (${copy.off} px)`);
          await shot(page, `structure-viewer-${name}-${colorScheme}`);
          await page.keyboard.press("Escape");
          await page.locator(".diagram-zoom").waitFor({ state: "detached" });
        } finally {
          await context.close();
        }
      } finally {
        await server.close();
      }
    });
  }
}

// A screenshot is unreadable at the card's width: the image is a button that opens the same viewer as a diagram, at its
// own size, fitted and back to 100%, and Escape gives the card focus back. A file picture's HTML document opens full
// window from its label row, in the frame that runs no script.
for (const { viewport, name } of viewports) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${viewport.width} wide, ${colorScheme}: a screenshot opens the viewer at its own size, and Escape gives the card focus back`, async () => {
      const rules = viewport.width <= 720 ? PHONE_RULES : DESKTOP_RULES;
      const root = await mkdtemp(join(tmpdir(), "pivot-report-image-"));
      const workingDir = join(root, "ticket");
      await mkdir(workingDir);
      // A drawing at a screenshot's size: the browser still gives the frame an image its natural pixels, as it does a PNG.
      const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#334155"/><text x="40" y="90" fill="#e2e8f0" font-size="48">screenshot</text></svg>';
      await writeFile(join(workingDir, "shot.svg"), picture);
      await writeFile(join(workingDir, "report.html"), '<!doctype html><html><body><h1>report body</h1><script>window.__ran = 1</script></body></html>');
      const server = await startConsole({
        tickets: [{ ticketId: "T1", title: "Show the screenshot", status: "working", updatedAt: AT, workingDir }],
        entries: { T1: [{ id: "start", at: AT - 1, kind: "user", text: "show the screenshot" }] },
      });
      try {
        const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, { colorScheme });
        try {
          server.push("T1", [
            { id: "i1", at: AT, kind: "report", text: "Report: image.", report: { state: "ready", text: "The screenshot:", ticketId: "T1", picture: { type: "file", path: "shot.svg", kind: "image" } } },
            { id: "i2", at: AT + 1, kind: "report", text: "Report: document.", report: { state: "ready", text: "The document:", ticketId: "T1", picture: { type: "file", path: "report.html", kind: "html" } } },
          ]);
          const card = `${TICKET} .row.report[data-row-key="i1"]`;
          const opener = await page.waitForSelector(`${card} .imagewrap`);
          assert.equal(await opener.evaluate((element) => element.tagName), "BUTTON", "the image is a button, so Enter and Space open it");
          assert.match((await opener.getAttribute("aria-label")) ?? "", /크게 보기/, "and says what it does");
          const inCard = await opener.evaluate((element) => {
            const image = element.querySelector("img");
            return { natural: image?.naturalWidth ?? 0, drawn: image?.getBoundingClientRect().width ?? 0 };
          });
          assert.equal(inCard.natural, 1200, "the file loads at its own size");
          assert.ok(inCard.drawn < inCard.natural, `the card shrinks it: ${inCard.drawn} < ${inCard.natural}`);
          const target = await opener.boundingBox();
          assert.ok(target !== null && target.width >= rules.target && target.height >= rules.target, `the image is a target of ${rules.target} px (${target?.width}x${target?.height})`);
          await page.locator(card).scrollIntoViewIfNeeded();
          await shot(page, `image-card-${name}-${colorScheme}`);

          const percent = async (): Promise<number> => Number.parseInt((await page.textContent(".diagram-zoom-scale")) ?? "0", 10);
          const viewer = page.locator(".diagram-zoom");
          await opener.focus();
          await page.keyboard.press("Enter");
          await viewer.waitFor();
          assert.equal(await viewer.getAttribute("role"), "dialog");
          assert.equal(await viewer.getAttribute("aria-modal"), "true", "the viewer is a modal dialog");
          await page.waitForSelector("#app[inert]");
          const fitted = await percent();
          assert.ok(fitted <= 100, `fit shows the whole picture, never larger than it (${fitted}%)`);
          // The look rules a viewer must hold: the page's heading and its one status line are the page's own, behind the
          // overlay and inert, so they are not measured over it.
          const look = await page.evaluate(measureLook, { ...rules, root: ".diagram-zoom" });
          assert.ok(look.checked.targets >= 5, `the viewer drew its controls: ${JSON.stringify(look.checked)}`);
          assert.deepEqual(
            { contrast: look.contrast, type: look.type, spacing: look.spacing, targets: look.targets, overflow: look.overflow, uppercase: look.uppercase, backgrounds: look.backgrounds, unnamed: look.unnamed },
            { contrast: [], type: [], spacing: [], targets: [], overflow: [], uppercase: [], backgrounds: [], unnamed: [] },
            `${viewport.width} ${colorScheme}: the viewer follows the look rules`,
          );
          await shot(page, `image-viewer-fit-${name}-${colorScheme}`);

          await page.click(".diagram-zoom-actual");
          await page.waitForFunction(() => document.querySelector(".diagram-zoom-scale")?.textContent === "100%");
          const actual = await page.locator(".diagram-zoom-art img").evaluate((element) => element.getBoundingClientRect().width);
          assert.ok(Math.abs(actual - 1200) < 1, `1:1 draws the picture at its own pixels (${actual})`);
          await shot(page, `image-viewer-actual-${name}-${colorScheme}`);
          await page.click(".diagram-zoom-fit");
          await page.waitForFunction(() => Number.parseInt(document.querySelector(".diagram-zoom-scale")?.textContent ?? "100", 10) < 100);

          await page.keyboard.press("Escape");
          await viewer.waitFor({ state: "detached" });
          await page.waitForFunction(() => document.activeElement?.classList.contains("imagewrap") ?? false);
          await page.waitForSelector("#app:not([inert])");

          // Space opens it too, and a click beside the picture is the backdrop that closes it.
          await page.keyboard.press("Space");
          await viewer.waitFor();
          await page.mouse.click(6, 6);
          await viewer.waitFor({ state: "detached" });
          await page.waitForFunction(() => document.activeElement?.classList.contains("imagewrap") ?? false);

          const documentCard = `${TICKET} .row.report[data-row-key="i2"]`;
          await page.waitForSelector(`${documentCard} iframe`);
          await page.locator(`${documentCard} .file-open`).click();
          await viewer.waitFor();
          const frameElement = await page.waitForSelector(".diagram-zoom-frame");
          const frame = await frameElement.contentFrame();
          assert.ok(frame !== null, "the document is in a frame");
          await frame.waitForSelector("h1");
          assert.equal(await frame.evaluate(() => document.querySelector("h1")?.textContent), "report body");
          assert.equal(await frame.evaluate(() => (window as { __ran?: number }).__ran), undefined, "the document's script does not run in the full window either");
          assert.equal(await frameElement.getAttribute("sandbox"), "", "the frame keeps its empty sandbox");
          const full = await page.locator(".diagram-zoom-frame").boundingBox();
          assert.ok(full !== null && full.width >= viewport.width - 1 && full.height >= viewport.height - 1, `the document fills the window (${full?.width}x${full?.height})`);
          await shot(page, `file-frame-${name}-${colorScheme}`);
          // The close button is the way out while the reader is inside the document, and it gives the card its focus back.
          // Whether Escape also closes from there is what #421's option B does not promise: the frame is a browsing context
          // of its own, and this harness let that key reach the page in some runs (3 of 24), so nothing pins the negative.
          await page.click(".diagram-zoom-close");
          await viewer.waitFor({ state: "detached" });
          await page.waitForFunction(() => document.activeElement?.classList.contains("file-open") ?? false);
          // Escape closes the viewer while the reader's focus is on the page, which its empty sandbox keeps free of script.
          await page.locator(`${documentCard} .file-open`).click();
          await viewer.waitFor();
          await page.waitForSelector(".diagram-zoom-frame");
          await page.keyboard.press("Escape");
          await viewer.waitFor({ state: "detached" });
          await page.waitForFunction(() => document.activeElement?.classList.contains("file-open") ?? false);
        } finally {
          await context.close();
        }
      } finally {
        await server.close();
        await rm(root, { recursive: true, force: true });
      }
    });
  }
}

test("a document that opens with something that looks like its head still makes no request", async () => {
  // The policy is what keeps a document from loading anything of its own, and a `<meta>` policy covers only the bytes
  // that follow it. A `<header>`, or a comment that spells `<head>`, used to push the policy into a place a browser
  // ignores, which left the document free to load what it liked (#421).
  let hits = 0;
  const pixel = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#334155"/></svg>';
  const probe = createServer((_request, response) => {
    hits += 1;
    response.writeHead(200, { "content-type": "image/svg+xml" });
    response.end(pixel);
  });
  await new Promise<void>((listening) => probe.listen(0, "127.0.0.1", listening));
  const address = probe.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const image = `http://127.0.0.1:${port}/pixel.svg`;
  const root = await mkdtemp(join(tmpdir(), "pivot-report-confine-"));
  const workingDir = join(root, "ticket");
  await mkdir(workingDir);
  await writeFile(join(workingDir, "report.html"), `<!doctype html><!-- <head> --><html><body><header><h1>report body</h1></header><img src="${image}" alt=""><script>window.__ran = 1</script></body></html>`);
  // A comment a browser ends early: it closes at `<!-->`, so this document's image and doctype follow the comment, read
  // as one comment only by an insertion that reads it longer than the parser does.
  await writeFile(join(workingDir, "abrupt.html"), `<!--><img src="${image}" alt="">--><!doctype html><html><body><h1>abrupt</h1><script>window.__ran = 1</script></body></html>`);
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Confine the document", status: "working", updatedAt: AT, workingDir }],
    entries: { T1: [{ id: "start", at: AT - 1, kind: "user", text: "confine the document" }] },
  });
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
    try {
      // The probe answers a browser's request, so a count that does not move means the frame asked for nothing.
      const loaded = await page.evaluate(
        (src) => new Promise<number>((done) => {
          const drawn = new Image();
          drawn.onload = () => done(drawn.naturalWidth);
          drawn.onerror = () => done(-1);
          drawn.src = src;
        }),
        image,
      );
      assert.equal(loaded, 8, "the probe answers an image the page asks for");
      assert.equal(hits, 1, "and counted that request");
      server.push("T1", [{ id: "c1", at: AT, kind: "report", text: "Report: document.", report: { state: "ready", text: "The document:", ticketId: "T1", picture: { type: "file", path: "report.html", kind: "html" } } }]);
      const frameElement = await page.waitForSelector(`${TICKET} .row.report[data-row-key="c1"] iframe`);
      const frame = await frameElement.contentFrame();
      assert.ok(frame !== null, "the document is in a frame");
      await frame.waitForSelector("h1");
      assert.equal(await frame.evaluate(() => document.querySelector("h1")?.textContent), "report body", "the document is drawn");
      const drawn = await drawnIn(frame);
      assert.deepEqual(drawn, { complete: true, natural: 0 }, "the policy blocked the document's image");
      assert.equal(await frame.evaluate(() => (window as { __ran?: number }).__ran), undefined, "and its script never ran");
      assert.equal(hits, 1, "so the document made no request of its own");
      server.push("T1", [{ id: "c2", at: AT + 1, kind: "report", text: "Report: abrupt.", report: { state: "ready", text: "The abrupt document:", ticketId: "T1", picture: { type: "file", path: "abrupt.html", kind: "html" } } }]);
      const abruptElement = await page.waitForSelector(`${TICKET} .row.report[data-row-key="c2"] iframe`);
      const abrupt = await abruptElement.contentFrame();
      assert.ok(abrupt !== null, "the second document is in a frame");
      // The image is real content the parser opened before the doctype, which is what makes the comment's early close a
      // hole the policy has to lead rather than follow (#421, review).
      await abrupt.waitForSelector("img", { state: "attached" });
      assert.deepEqual(await drawnIn(abrupt), { complete: true, natural: 0 }, "the policy blocked the image the comment tried to open early");
      assert.equal(hits, 1, "and that document made no request either");
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
    probe.closeAllConnections();
    await new Promise<void>((closed) => probe.close(() => closed()));
  }
});

test("a wide table that is still being written says it scrolls", async () => {
  const columns = ["step", "owner", "state", "started", "ended", "duration", "exit", "notes"];
  const markdown = [`| ${columns.join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`, `| ${columns.map((_, index) => `cell ${index + 1}`).join(" | ")} |`].join("\n");
  const server = await startConsole({
    tickets: [{ ticketId: "T2", title: "Write a table", status: "working", updatedAt: AT }],
    entries: { T2: [{ id: "start", at: AT - 1, kind: "user", text: "write the table" }] },
  });
  try {
    const view = ".conv[data-view='ticket:T2']";
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T2`, PHONE);
    try {
      await page.waitForSelector(`${view} >> text=write the table`);
      const partial: PartialAnswer = { gen: "task-2:0:1", since: AT, blocks: [{ index: 0, kind: "text", text: markdown, closed: false }] };
      server.partial("T2", partial);
      await page.waitForSelector(`${view} .row.streaming .tablewrap table`);
      await page.waitForSelector(`${view} .row.streaming .table-hint`);
      assert.match((await page.textContent(`${view} .row.streaming .table-hint`)) ?? "", /옆으로 넘겨 보기/);
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});

test("a Report table follows its container width without changing the window",  async () => {
  const server = await startConsole({
    tickets: [{ ticketId: "T3", title: "Wide table", status: "working", updatedAt: AT }],
    entries: {
      T3: [
        {
          id: "r1",
          at: AT,
          kind: "report",
          text: "Report: wide table.",
          report: { state: "ready", text: "The steps:", ticketId: "T3", picture: table },
        },
      ],
    },
  });
  try {
    const view = ".conv[data-view='ticket:T3']";
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T3`, { width: 1600, height: 900 });
    try {
      const wrap = `${view} .report-picture[data-picture="table"] .tablewrap`;
      await page.waitForSelector(`${wrap} table`);
      const picture = page.locator(`${view} .picture-table`);
      for (const width of [760, 400, 760]) {
        await picture.evaluate((element, width) => { (element as HTMLElement).style.width = `${width}px`; }, width);
        await page.waitForFunction(({ selector, narrow }) => {
          const row = document.querySelector(`${selector} tbody tr`);
          return row !== null && getComputedStyle(row).display === (narrow ? "grid" : "table-row");
        }, { selector: wrap, narrow: width < 560 });
        assert.equal(await picture.locator(".table-cell-label").first().isVisible(), width < 560);
        assert.equal(await picture.locator("thead").evaluate((element) => getComputedStyle(element).position), width < 560 ? "absolute" : "static");
      }
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});

// A `push` while nothing follows the conversation used to be a silent no-op, so a page that had drawn its history and not
// yet opened its stream lost the row it should have shown. That is the shape of the CI hang on "390 wide, dark": a
// Report card that never appeared, then ten seconds of waiting for it.
test("an entry pushed before the page opened its follow still arrives", async () => {
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Listen late", status: "working", updatedAt: AT }],
    entries: { T1: [{ id: "before", at: AT - 1, kind: "user", text: "show the report" }] },
  });
  try {
    assert.equal(server.follows.length, 0, "no page is listening yet");
    server.push("T1", [{ id: "late", at: AT, kind: "assistant", text: "written before the page listened" }]);
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE, { colorScheme: "dark" });
    try {
      await page.waitForSelector(`${TICKET} [data-row-key="late"]`);
      assert.match((await page.textContent(`${TICKET} [data-row-key="late"]`)) ?? "", /written before the page listened/);
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});
