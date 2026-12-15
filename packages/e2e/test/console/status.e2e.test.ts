// The connection and the Health board in words (#148), in Chrome at 1280 wide: both sit in the left sidebar's foot, the
// frame's only bottom now that the sidebar runs the window's full height (#402); the Health board is one line whose
// entries open above the foot, those not ok first; a failed Ticket-list read marks the list stale and leaves the
// connection alone; a host that goes away turns the connection into "cannot reach Pivot" with the last event's time and
// a Retry, and Retry reconnects without a reload once the host answers again.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

const NOW = Date.now();

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW }],
    entries: { main: [{ id: "m1", at: NOW, kind: "user", text: "main entry 1" }], T1: [] },
    health: [
      { key: "core/main-compaction", status: "ok", detail: "no compaction failure", updatedAt: NOW },
      { key: "receipt/r-0123456789abcdef", status: "degraded", detail: "pending for 2 hours", updatedAt: NOW },
      { key: "core/watchdog", status: "ok", detail: "watching", updatedAt: NOW },
    ],
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

test("the Health board is one line in the sidebar's foot, and its entries open above it with the one that needs attention first", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector(".side-foot .health-summary >> text=점검 3개 중 1개 주의 필요");
    assert.equal(await page.isVisible(".health-list"), false, "the entries start closed");
    await page.click(".side-foot .health-summary");
    await page.waitForSelector(".health-list", { state: "visible" });
    assert.deepEqual(await page.$$eval(".health-entry .health-key", (keys) => keys.map((key) => key.textContent)), ["receipt/r-0123456789abcdef", "core/main-compaction", "core/watchdog"]);
    const box = await page.$eval(".health-list", (list) => list.getBoundingClientRect().toJSON() as DOMRect);
    const summary = await page.$eval(".side-foot .health-summary", (line) => line.getBoundingClientRect().toJSON() as DOMRect);
    const foot = await page.$eval(".side-foot", (line) => line.getBoundingClientRect().toJSON() as DOMRect);
    assert.ok(box.bottom <= summary.top && box.top >= 0 && box.right <= DESKTOP.width, `the list sits whole above its line: ${JSON.stringify({ box, summary })}`);
    assert.equal(foot.bottom, DESKTOP.height, "the foot is the window's bottom row, under no status bar");
    assert.equal(await page.locator("footer.statusbar").count(), 0, "and no bar spans the window under it");
  } finally {
    await context.close();
  }
});

test("a failed Ticket-list read marks the list stale and leaves the connection alone", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.click('.left-tickets');
    await page.waitForSelector('.sidebar .nav-item:has-text("Fix the build")');
    // The list's reads (`/api/tickets?status=…`), not a single Ticket's.
    const list = /\/api\/tickets\?/;
    await page.route(list, (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"Pivot is not open"}' }));
    // The page reads the list again when its window gains focus.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForSelector(".sidebar .nav-stale >> text=목록을 새로 읽지 못했습니다");
    assert.ok(await page.isVisible('.sidebar .nav-item:has-text("Fix the build")'), "the list read before stays");
    assert.equal(await page.textContent(".side-foot .conn-text"), "연결됨");
    await page.unroute(list);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForSelector(".sidebar .nav-stale", { state: "detached" });
  } finally {
    await context.close();
  }
});

test("a host that goes away: the connection says it cannot reach Pivot with the last event's time; Retry reconnects without a reload", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  const down = /\/api\/(history|follow)\b/;
  try {
    await page.waitForSelector(".side-foot .conn[data-state=live]");
    const loaded = await page.evaluate(() => performance.timeOrigin);
    // The host's answer while nothing serves the port: every read and follow is refused, and the open follows end.
    await page.route(down, (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"Pivot is not open"}' }));
    server.dropFollows();
    // Each failed attempt is retried after 2 s; the third in a row turns "reconnecting" into "cannot reach".
    await page.waitForSelector(".side-foot .conn[data-state=unreachable]", { timeout: 15_000 });
    const label = await page.textContent(".side-foot .conn-text");
    assert.match(label ?? "", /^Pivot에 연결할 수 없습니다 · 마지막 수신 \d\d:\d\d$/);
    assert.ok(await page.isVisible(".side-foot .conn-retry"));
    assert.notEqual(await page.textContent(".side-foot .conn-detail"), "", "the raw error is kept, apart from the label");
    await page.unroute(down);
    await page.click(".side-foot .conn-retry");
    await page.waitForSelector(".side-foot .conn[data-state=live]");
    assert.equal(await page.isVisible(".side-foot .conn-retry"), false);
    assert.equal(await page.evaluate(() => performance.timeOrigin), loaded, "the same page, not a reload");
  } finally {
    await context.close();
  }
});
