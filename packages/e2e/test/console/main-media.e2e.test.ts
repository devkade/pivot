// Main's ordinary assistant answers and streaming answers use the same rich Markdown as Reports.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DESKTOP, launchBrowser, PHONE, startConsole } from "./page.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const AT = 1_790_000_000_000;

for (const viewport of [{ ...DESKTOP, height: 1000 }, PHONE]) {
  test(`${viewport.width} wide: Main draws local, remote and data images, tables, code, lists and Mermaid`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pivot-main-media-"));
    const path = join(root, "T1", "shots", "example.svg");
    await mkdir(join(root, "T1", "shots"), { recursive: true });
    await writeFile(path, '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="64" viewBox="0 0 360 64"><rect width="360" height="64" rx="8" fill="#176b87"/><text x="24" y="39" font-family="sans-serif" font-size="22" fill="white">Main · inline local image</text></svg>');
    const text = [
      "## Main rich content",
      `![Local image](${path})`,
      `![Data image](data:image/png;base64,${PNG})`,
      "![Remote image](https://images.example.test/example.png)",
      "| Content | Result |", "| --- | --- |", "| Markdown | Inline |",
      "- Lists work", "- **Formatting** works", "", "```ts", "const ready = true;", "```",
      "```mermaid", "flowchart LR", "  Main --> Image", "  Main --> Markdown", "  Main --> Diagram", "```",
      `![Missing image](${join(root, "missing.png")})`,
    ].join("\n");
    const server = await startConsole({ ticketFileRoot: root, tickets: [], entries: { main: [{ id: "media", at: AT, kind: "assistant", text }] } });
    const browser = await launchBrowser();
    try {
      // Install the remote image fixture before navigation; the missing local image intentionally returns 404.
      const context = await browser.newContext({ viewport });
      context.setDefaultTimeout(10_000);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.route("https://images.example.test/**", (route) => route.fulfill({ contentType: "image/png", body: Buffer.from(PNG, "base64") }));
        await page.goto(`${server.url}#/main`);
        if (viewport.width < 600) {
          await page.click(".drawer-left-toggle");
          await page.click("#phone-left .lnav");
        } else {
          await page.click('.sidebar .ws-item:has-text("Main")');
        }
        const main = page.locator(".conv[data-view='main']:visible");
        for (const name of ["Local image", "Data image", "Remote image"]) {
          const img = main.getByRole("img", { name, exact: true });
          await img.waitFor();
          await img.scrollIntoViewIfNeeded();
          await page.waitForFunction((alt) => [...document.images].some((img) => img.alt === alt && img.complete && img.naturalWidth > 0), name);
          const box = await img.boundingBox();
          assert.ok(box !== null && box.width <= viewport.width, "images fit the conversation");
        }
        await main.locator(".diagramwrap svg.pele-flowchart").waitFor();
        assert.match((await main.locator("table").textContent()) ?? "", /MarkdownInline/);
        assert.match((await main.locator("ul").textContent()) ?? "", /Lists work/);
        assert.match((await main.locator('.code-block[data-lang="ts"]').textContent()) ?? "", /const ready = true/);
        assert.match((await main.locator(".image-note").textContent()) ?? "", /Missing image/);
        assert.equal(await main.locator('img[src^="file:"]').count(), 0);
        // Save a compact overview with all requested evidence in a single browser frame.
        if (process.env.PIVOT_MAIN_SCREENSHOT_DIR !== undefined) {
          await main.locator(".conv-scroller").evaluate((el) => { el.scrollTop = 0; });
          await mkdir(process.env.PIVOT_MAIN_SCREENSHOT_DIR, { recursive: true });
          await page.screenshot({ path: join(process.env.PIVOT_MAIN_SCREENSHOT_DIR, `main-media-${viewport.width}.png`), fullPage: true, animations: "disabled" });
        }
        server.partial("main", { gen: "media-stream", since: Date.now(), blocks: [{ index: 0, kind: "text", text, closed: true }] });
        await main.locator(".row.streaming .markdown-image").first().waitFor();
        await main.locator(".row.streaming .diagramwrap svg.pele-flowchart").waitFor();
        assert.match((await main.locator(".row.streaming table").textContent()) ?? "", /MarkdownInline/);
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".row.streaming img")].some((img) => img.alt === "Local image" && img.complete && img.naturalWidth > 0));
        assert.deepEqual(errors, [], "Main media draws without script errors");
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
