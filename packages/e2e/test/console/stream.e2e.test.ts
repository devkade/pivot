// The page's two Markdown promises: an answer shows while it is written and becomes its committed entry without a
// duplicate, and a wide GFM table keeps its rows at phone width. Real host and page; the core is the console fake.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import type { PartialAnswer } from "@pivot/core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

const STREAM = ".conv[data-view='ticket:T1']";
const TABLE = ".conv[data-view='ticket:T2']";

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  const columns = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"].map((name) => `${name} column heading`);
  const table = [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    `| ${columns.map((_, index) => `row one cell ${index + 1}`).join(" | ")} |`,
  ].join("\n");
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Stream the answer", status: "working", updatedAt: Date.now() },
      { ticketId: "T2", title: "Draw a table", status: "working", updatedAt: Date.now() },
    ],
    entries: {
      T1: [{ id: "1", at: 1_000, kind: "user", text: "write the answer" }],
      T2: [{ id: "1", at: 1_000, kind: "assistant", text: `${table}\n\nRun:\n\`\`\`sh\npnpm test\n\`\`\`` }],
    },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

test("an Executor answer shows while it is written, then the committed entry replaces it once", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  try {
    await page.waitForSelector(`${STREAM} >> text=write the answer`);
    assert.equal(server.follows.some((follow) => follow.conversation === "T1" && follow.blocks), true, "the page asked for block events");
    const base = { gen: "task-1:0:1", since: Date.now() };
    const first: PartialAnswer = { ...base, blocks: [{ index: 0, kind: "text", text: "The first **half", closed: false }] };
    server.partial("T1", first);
    await page.waitForSelector(`${STREAM} .row.streaming`);
    const prose = `${STREAM} .row.streaming .prose`;
    assert.equal((await page.textContent(prose)) ?? "", "The first half", "an open bold draws as bold, not as its markers, before the entry commits");
    assert.equal(await page.locator(`${prose} strong`).textContent(), "half");
    const longer: PartialAnswer = { ...base, blocks: [{ index: 0, kind: "text", text: "The first **half** of the answer", closed: false }] };
    server.partial("T1", longer);
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent?.includes("The first half of the answer") === true, prose);
    assert.doesNotMatch((await page.textContent(prose)) ?? "", /\*\*/, "the closed marker leaves no asterisks on screen");
    const answer = "The first **half** of the answer\n\n```ts\nconst a = 1";
    server.partial("T1", { ...base, blocks: [{ index: 0, kind: "text", text: answer, closed: false }] });
    await page.waitForSelector(`${prose} .code-block`);
    assert.match((await page.textContent(`${prose} .code-block`)) ?? "", /const a = 1/, "an open fence draws its code before it closes");
    assert.doesNotMatch((await page.textContent(prose)) ?? "", /```/, "and no fence marker is invented in its text");
    server.push("T1", [{ id: "2", at: 2_000, kind: "assistant", text: answer }]);
    await page.waitForSelector(`${STREAM} .row.streaming`, { state: "detached" });
    const rows = (await page.textContent(`${STREAM} .conv-rows`)) ?? "";
    assert.equal(rows.match(/The first/g)?.length, 1, "the answer is drawn once, not once as a partial and once as an entry");
    assert.equal(await page.locator(`${STREAM} .row.assistant`).count(), 1);
  } finally {
    await context.close();
  }
});

test("a wide table keeps its rows and scrolls sideways at phone width; its code block still copies", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T2`, PHONE);
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(server.url).origin });
    await page.waitForSelector(`${TABLE} .tablewrap table`);
    const measured = await page.evaluate((selector) => {
      const wrap = document.querySelector(`${selector} .tablewrap`);
      const table = wrap?.querySelector("table");
      return {
        headers: table?.querySelectorAll("thead th").length ?? 0,
        rows: table?.querySelectorAll("tbody tr").length ?? 0,
        scroll: wrap?.scrollWidth ?? 0,
        client: wrap?.clientWidth ?? 0,
        overflow: wrap === null || wrap === undefined ? "" : getComputedStyle(wrap).overflowX,
      };
    }, TABLE);
    assert.equal(measured.headers, 8);
    assert.equal(measured.rows, 1, "the rows are kept, not dropped to fit");
    assert.equal(measured.overflow, "auto");
    assert.ok(measured.scroll > measured.client, `the table scrolls sideways (${measured.scroll} > ${measured.client})`);
    await page.click(`${TABLE} .code-block .copy`);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "pnpm test");
  } finally {
    await context.close();
  }
});
