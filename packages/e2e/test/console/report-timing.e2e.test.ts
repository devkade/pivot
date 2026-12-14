// Run with node --test packages/e2e/test/console/report-timing.e2e.test.ts.
// One sample per condition. Only request counts and rendered content gate the run.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole } from "./page.ts";

const SIZE = 260_020;
const DEPTHS = [0, 200, 2_000];

async function record(t: TestContext, page: Page, name: string, expected: number, surface: "body" | "file" | "list" = "body") {
  const sample = await page.evaluate((files) => {
    const start = performance.getEntriesByName("start")[0]?.startTime ?? 0;
    const marks = performance.getEntriesByName("display");
    const requests = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((entry) => {
      const url = new URL(entry.name);
      if (entry.startTime < start) return false;
      return files ? url.pathname.endsWith("/file") : (url.pathname === "/api/history" && url.searchParams.get("conversation") === "main") || url.pathname.includes("/reports/");
    });
    return {
      ms: marks.map((mark) => (mark.startTime - start).toFixed(1)),
      gets: requests.length,
      bytes: requests.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
    };
  }, surface !== "body");
  t.diagnostic(`${name} ms=${sample.ms.join("/")} GET=${sample.gets} bytes=${sample.bytes}`);
  assert.equal(sample.gets, expected, name);
  assert.equal(sample.ms.length, surface === "list" ? 2 : 1, name);
  assert.equal(sample.bytes > 0, expected > 0, name);
}

test("Report body from Main and from a fresh navigation at three history depths", async (t) => {
  const at = Date.now() - SIZE;
  const main = Array.from({ length: SIZE }, (_, i) => {
    const id = String(i + 1).padStart(8, "0");
    const depth = SIZE - i - 1;
    const index = DEPTHS.indexOf(depth);
    if (index < 0) return { id, at: at + i, kind: "user", text: `message ${i} ${"x".repeat(88)}` };
    const text = `ready ${depth}`;
    const report = { ticketId: "T1", seq: DEPTHS.length - index, state: "ready", text, receivedAt: at + i };
    return { id, at: at + i, kind: "report", text, report };
  });
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Timing", status: "working", updatedAt: Date.now(), latestReport: main.at(-1)?.report }],
    entries: { main },
  });
  t.after(() => server.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  t.diagnostic(`Chrome ${browser.version()} Main=${SIZE}`);
  for (const cold of [false, true]) {
    for (const [index, depth] of DEPTHS.entries()) {
      const page = await browser.newPage({ viewport: DESKTOP });
      const hash = `#/report/T1/${DEPTHS.length - index}`;
      await page.addInitScript((expected) => {
        const observer = new MutationObserver(() => {
          if (document.querySelector(".report-body")?.textContent !== expected) return;
          performance.mark("display");
          observer.disconnect();
        });
        observer.observe(document, { childList: true, subtree: true, characterData: true });
      }, `ready ${depth}`);
      await page.goto(server.url + (cold ? hash : "#/main"));
      if (!cold) {
        await page.getByText(`message ${SIZE - 2} `).first().waitFor();
        await page.evaluate((hash) => {
          performance.mark("start");
          location.hash = hash;
        }, hash);
      }
      await page.locator(".report-body").waitFor();
      assert.equal(await page.locator(".report-body").textContent(), `ready ${depth}`);
      // Main already holds the newest Report. All other documents use one direct read.
      await record(t, page, `${cold ? "cold" : "warm"} depth=${depth}`, Number(cold || depth > 0));
      await page.close();
    }
  }
});

async function writeFiles(page: Page, dir: string) {
  for (const [name, count] of [["s.html", 64], ["l.html", 3800]] as const) {
    const paragraphs = `<p>${"x ".repeat(60)}</p>`.repeat(count);
    await writeFile(join(dir, name), `<!doctype html><h1>Ready</h1>${paragraphs}`);
  }
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 500;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas context");
    const image = ctx.createImageData(canvas.width, canvas.height);
    let seed = 1;
    for (let i = 0; i < image.data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      image.data[i] = i % 4 === 3 ? 255 : seed >>> 24;
    }
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL().split(",")[1];
  });
  await writeFile(join(dir, "p.png"), Buffer.from(png, "base64"));
}

async function openFiles(page: Page, route: string, back: boolean, count: number) {
  await page.evaluate(({ route, back, count }) => {
    performance.clearMarks();
    performance.clearResourceTimings();
    const loaded = new Set<Element>();
    function load(event: Event) {
      const el = event.target;
      if (!(el instanceof Element) || !el.matches(".file-frame,.file-image")) return;
      const first = loaded.size === 0;
      loaded.add(el);
      const complete = [...loaded].filter((element) => element.isConnected).length === count;
      if (first || complete) performance.mark("display");
      if (complete) document.removeEventListener("load", load, true);
    }
    document.addEventListener("load", load, true);
    performance.mark("start");
    if (back) document.querySelector<HTMLElement>(`.tab-label[data-view="${route.replaceAll("/", ":")}"]`)?.click();
    else location.hash = `#/${route}`;
  }, { route, back, count });
  await page.waitForFunction((marks) => performance.getEntriesByName("display").length === marks, count === 1 ? 1 : 2);
}

test("Report files on first open, reopen and tab return, including first/last load in a six-row list", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "report-timing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const at = Date.now();
  const files = ["s.html", "l.html", "p.png"];
  const entries = [...files, ...files].map((path, i) => ({
    id: `r${i}`, at: at + i, kind: "report",
    report: {
      ticketId: "T1", seq: i + 1, state: "ready", text: `File ${i}`, receivedAt: at + i,
      picture: { type: "file", kind: path.endsWith("png") ? "image" : "html", path },
    },
  }));
  const server = await startConsole({
    tickets: [
      { ticketId: "T2", title: "Empty", status: "working", updatedAt: at },
      { ticketId: "T1", title: "Files", status: "working", updatedAt: at, workingDir: dir, latestReport: entries.at(-1)?.report },
    ],
    entries: { T2: [{ id: "e", at, kind: "user", text: "empty" }], main: entries, T1: entries },
  });
  t.after(() => server.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const { page, context } = await openConsole(browser, `${server.url}#/ticket/T2`, DESKTOP);
  await writeFiles(page, dir);
  for (const [i, name] of [...files, "list"].entries()) {
    const list = name === "list";
    const route = list ? "ticket/T1" : `report/T1/${i + 1}`;
    for (const mode of ["first", "reopen", "return"]) {
      await openFiles(page, route, mode === "return", list ? entries.length : 1);
      await record(t, page, `${name} ${mode}`, list ? 6 : 1, list ? "list" : "file");
      const widths = await page.locator("img.file-image").evaluateAll((images) => images.map((img) => (img as HTMLImageElement).naturalWidth));
      assert.deepEqual(widths, list ? [800, 800] : name === "p.png" ? [800] : []);
      const frames = await page.locator("iframe.file-frame").all();
      const titles = await Promise.all(frames.map((frame) => frame.getAttribute("title")));
      assert.deepEqual([...titles].sort(), list ? ["l.html", "l.html", "s.html", "s.html"] : name === "p.png" ? [] : [name]);
      for (const [index, frame] of frames.entries()) {
        const title = titles[index];
        assert.equal(await frame.contentFrame().locator("p").count(), title === "l.html" ? 3800 : 64);
      }
      // Close after first open. Keep the reopened tab alive while switching away.
      await page.locator(mode === "reopen" ? '.tab-label[data-view="ticket:T2"]' : ".tab:has(.tab-label[aria-selected=true]) .tab-close").click();
      await page.locator('.conv[data-view="ticket:T2"]').waitFor();
    }
  }
  await context.close();
});
