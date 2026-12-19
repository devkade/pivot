// #304: a Ticket file path written in answer or Report prose opens by its kind, in a Ticket's conversation, on a
// Report's own page and in Main's conversation; code spans, fences and links keep their text.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";

const AT = 1_790_000_000_000;
const TICKET = ".conv[data-view='ticket:T1']";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

let browser: Browser;
before(async () => {
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

const viewports: readonly { readonly viewport: Viewport; readonly name: string }[] = [
  { viewport: { width: 1440, height: 900 }, name: "desktop" },
  { viewport: PHONE, name: "phone" },
];

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.PIVOT_FILE_LINKS_SCREENSHOT_DIR;
  if (dir === undefined) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled" });
}

/** The text one dialog holds, after it replaced the note it showed while reading. */
async function waitForDialogContent(page: Page, selector: string): Promise<void> {
  await page.waitForSelector(`.file-dialog ${selector}`);
}

for (const { viewport, name } of viewports) {
  test(`${viewport.width} wide: prose paths in a Ticket's Report open by kind, and a missing file leaves a note`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pivot-file-links-"));
    const workingDir = join(root, "T1");
    await mkdir(join(workingDir, "demo"), { recursive: true });
    await mkdir(join(workingDir, "docs"), { recursive: true });
    await mkdir(join(workingDir, "shots"), { recursive: true });
    await writeFile(join(workingDir, "demo", "index.html"), '<!doctype html><html><body><h1>Demo page</h1><script>window.__ran = 1</script></body></html>');
    await writeFile(join(workingDir, "docs", "notes.md"), "# Notes\n\nThe detail is sample.txt.\n");
    await writeFile(join(workingDir, "index.ts"), "export const answer = 42");
    await writeFile(join(workingDir, "docs", "sample.txt"), "the sample detail");
    await writeFile(join(workingDir, "shots", "shot.png"), Buffer.from(PNG, "base64"));
    const text = [
      "The result is in demo/index.html and the shot in shots/shot.png.",
      "The notes are in docs/notes.md; a missing file is nope/absent.md.",
      "Node.js [root](index.ts) [relative](./index.ts) [outside](../index.ts) [nested](src/../index.ts)",
      "The same page in a code span is `demo/index.html`, and as a link it is [the demo](demo/index.html).",
      "```\ndemo/index.html\n```",
    ].join("\n\n");
    const report = { state: "ready", text, ticketId: "T1", seq: 1, receivedAt: AT + 1 };
    const server = await startConsole({
      ticketFileRoot: root,
      tickets: [{ ticketId: "T1", title: "Make the demo", status: "working", updatedAt: AT, workingDir }],
      entries: {
        main: [{ id: "r1", at: AT + 1, kind: "report", text, report }],
        T1: [
          { id: "start", at: AT - 1, kind: "user", text: "make the demo" },
          { id: "r1", at: AT + 1, kind: "report", text, report },
        ],
      },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        const prose = page.locator(`${TICKET} .row.report .prose`);
        await prose.locator(".file-link").first().waitFor();
        const links = await prose.locator(".file-link").allTextContents();
        assert.deepEqual(links, ["demo/index.html", "shots/shot.png", "docs/notes.md", "nope/absent.md", "root", "relative", "demo/index.html", "the demo"]);
        for (const label of ["root", "relative"]) {
          await prose.getByRole("button", { name: label, exact: true }).click();
          await waitForDialogContent(page, "pre");
          assert.equal(await page.locator(".file-dialog pre").textContent(), "export const answer = 42");
          await page.keyboard.press("Escape");
          await page.locator(".file-dialog").waitFor({ state: "detached" });
        }
        assert.equal(await prose.locator("code .file-link").count(), 1, "a code span that is a Ticket file keeps its text and opens it");
        assert.equal(await prose.locator(".code-block .file-link").count(), 0, "a fenced block is never a link");
        await shot(page, `ticket-links-${name}`);

        // The issue's two formatted forms open the same file: the code-span path, and a relative Markdown link.
        for (const selector of ["code .file-link", ".file-link:has-text('the demo')"]) {
          await prose.locator(selector).click();
          const frameElement = await page.waitForSelector(".file-dialog iframe");
          const frame = await frameElement.contentFrame();
          assert.ok(frame !== null, `${selector} opens the Ticket's HTML file in a frame`);
          await frame.waitForSelector("h1");
          assert.equal(await frame.evaluate(() => document.querySelector("h1")?.textContent), "Demo page");
          await page.keyboard.press("Escape");
          await page.locator(".file-dialog").waitFor({ state: "detached" });
        }

        // HTML: a frame that runs no script, holding the file's own page.
        const pageLink = prose.locator(".file-link", { hasText: "demo/index.html" }).first();
        await pageLink.click();
        const dialog = page.locator('.file-dialog');
        await dialog.waitFor();
        const frameElement = await page.waitForSelector(".file-dialog iframe");
        assert.equal(await frameElement.getAttribute("sandbox"), "", "the file's frame has an empty sandbox");
        const frame = await frameElement.contentFrame();
        assert.ok(frame !== null, "the HTML file is drawn in a frame");
        await frame.waitForSelector("h1");
        assert.equal(await frame.evaluate(() => document.querySelector("h1")?.textContent), "Demo page");
        assert.equal(await frame.evaluate(() => (window as { __ran?: number }).__ran), undefined, "the file's script did not run");
        await shot(page, `ticket-html-dialog-${name}`);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement?.classList.contains("file-link") ?? false);

        // Image: drawn from the host's confined read, never a file: URL.
        await prose.locator(".file-link", { hasText: "shots/shot.png" }).click();
        const image = await page.waitForSelector(".file-dialog img");
        assert.match(await image.evaluate((element) => (element as HTMLImageElement).src), /^data:image\/png;base64,iVBOR/);
        await shot(page, `ticket-image-dialog-${name}`);
        await page.keyboard.press("Escape");
        await page.locator('.file-dialog').waitFor({ state: "detached" });

        // Markdown: rendered, and a relative path inside it resolves against its own folder.
        await prose.locator(".file-link", { hasText: "docs/notes.md" }).click();
        await page.waitForSelector('.file-dialog .prose h1');
        assert.equal(await page.locator('.file-dialog .prose h1').textContent(), "Notes");
        await shot(page, `ticket-markdown-dialog-${name}`);
        // The document's own source is one tap away, and the rendered body comes back.
        await page.locator(".file-dialog button", { hasText: "원문 보기" }).click();
        await page.waitForSelector(".file-dialog pre");
        assert.match((await page.textContent(".file-dialog pre")) ?? "", /# Notes/);
        await page.locator(".file-dialog button", { hasText: "원문 보기" }).click();
        await page.waitForSelector('.file-dialog .prose h1');
        await page.locator('.file-dialog .file-link', { hasText: "sample.txt" }).first().click();
        await waitForDialogContent(page, "pre");
        assert.equal(await page.locator('.file-dialog').last().locator("pre").textContent(), "the sample detail");
        // One Escape closes the file the document linked, and the one after closes the document it came from.
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.querySelectorAll(".file-dialog").length === 1);
        await page.keyboard.press("Escape");
        await page.locator('.file-dialog').waitFor({ state: "detached" });

        // Unknown: a note, never an error.
        await prose.locator(".file-link", { hasText: "nope/absent.md" }).click();
        await page.waitForSelector('.file-dialog [role="note"]');
        assert.match((await page.textContent('.file-dialog [role="note"]')) ?? "", /파일을 찾을 수 없습니다/);
        await shot(page, `ticket-missing-note-${name}`);
        await page.keyboard.press("Escape");
        await page.locator('.file-dialog').waitFor({ state: "detached" });
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test(`${viewport.width} wide: a Report's own page opens a relative path, and an image draws inline, like its row`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pivot-report-links-"));
    const workingDir = join(root, "T1");
    await mkdir(join(workingDir, "demo"), { recursive: true });
    await mkdir(join(workingDir, "shots"), { recursive: true });
    await writeFile(join(workingDir, "demo", "index.html"), '<!doctype html><html><body><h1>Demo page</h1></body></html>');
    await writeFile(join(workingDir, "shots", "shot.png"), Buffer.from(PNG, "base64"));
    const text = ["Open demo/index.html for the page.", "[The page as a link](demo/index.html).", "![The shot](shots/shot.png)"].join("\n\n");
    const report = { state: "ready", text, ticketId: "T1", seq: 1, receivedAt: AT + 1 };
    const server = await startConsole({
      ticketFileRoot: root,
      tickets: [{ ticketId: "T1", title: "Make the demo", status: "completed", updatedAt: AT, workingDir }],
      entries: { main: [{ id: "r1", at: AT + 1, kind: "report", text, report }], T1: [] },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/report/T1/1`, viewport);
      try {
        const prose = page.locator(".report-page .prose");
        await prose.locator(".file-link").first().waitFor();
        assert.deepEqual(await prose.locator(".file-link").allTextContents(), ["demo/index.html", "The page as a link"]);
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".report-page img.markdown-image")].some((image) => image.complete && image.naturalWidth > 0));
        await shot(page, `report-links-${name}`);

        await prose.locator(".file-link", { hasText: "The page as a link" }).click();
        const frameElement = await page.waitForSelector(".file-dialog iframe");
        assert.equal(await frameElement.getAttribute("sandbox"), "");
        const frame = await frameElement.contentFrame();
        assert.ok(frame !== null, "the Report page opens the HTML file in a frame");
        await frame.waitForSelector("h1");
        assert.equal(await frame.evaluate(() => document.querySelector("h1")?.textContent), "Demo page");
        await shot(page, `report-html-dialog-${name}`);
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test(`${viewport.width} wide: Main links an absolute path under the ticket root, and leaves relative words alone`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pivot-main-links-"));
    const workingDir = join(root, "T1");
    await mkdir(join(workingDir, "demo"), { recursive: true });
    await writeFile(join(workingDir, "demo", "index.html"), '<!doctype html><html><body><h1>Demo page</h1></body></html>');
    const absolute = join(workingDir, "demo", "index.html");
    const text = `The Executor left the demo at ${absolute}. A relative demo/index.html stays text here.`;
    const server = await startConsole({
      ticketFileRoot: root,
      tickets: [{ ticketId: "T1", title: "Make the demo", status: "working", updatedAt: AT, workingDir }],
      entries: { main: [{ id: "m1", at: AT, kind: "assistant", text }], T1: [] },
    });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
      try {
        const main = page.locator(".conv[data-view='main'] .row.assistant .prose");
        const links = main.locator(".file-link");
        await links.first().waitFor();
        assert.deepEqual(await links.allTextContents(), [absolute]);
        assert.match((await main.textContent()) ?? "", /A relative demo\/index\.html stays text here\./);
        await shot(page, `main-links-${name}`);

        await links.first().click();
        const frameElement = await page.waitForSelector(".file-dialog iframe");
        const frame = await frameElement.contentFrame();
        assert.ok(frame !== null, "Main opens the Ticket's HTML file in a frame");
        await frame.waitForSelector("h1");
        assert.equal(await frame.evaluate(() => document.querySelector("h1")?.textContent), "Demo page");
        await shot(page, `main-html-dialog-${name}`);
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
