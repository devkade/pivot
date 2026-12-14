// The open view lives in the URL (#146): a reload and Back return to it, a pasted fragment opens what it names, the tab
// title names the view, and a Ticket the host says it does not know falls back to Main once. A failed read is no answer
// about a Ticket, so it never costs the address its Ticket. Checked in Chrome at 1280 wide.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

const T1 = '.conv[data-view="ticket:T1"] >> text=build entry 1';
const T2 = '.conv[data-view="ticket:T2"] >> text=notes entry 1';
const hashOf = (page: Page) => new URL(page.url()).hash;

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: Date.now() },
      { ticketId: "T2", title: "Write the notes", status: "working", updatedAt: Date.now() - 1000 },
    ],
    entries: {
      main: [{ id: "m1", at: Date.now(), kind: "user", text: "main entry 1" }],
      T1: [{ id: "b1", at: Date.now(), kind: "user", text: "build entry 1" }],
      T2: [{ id: "n1", at: Date.now(), kind: "user", text: "notes entry 1" }],
    },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

test("an opened Ticket survives a reload, Back returns to Main and Forward to the Ticket, and the title follows", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.waitForFunction(() => document.title === "Main \u00b7 console-test");
    await page.click(".left-tickets");
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    await page.waitForSelector(T1);
    assert.equal(hashOf(page), "#/ticket/T1");
    await page.waitForFunction(() => document.title === "T-1 · Fix the build \u00b7 console-test");
    await page.reload();
    await page.waitForSelector(T1);
    assert.equal(hashOf(page), "#/ticket/T1", "the reload opens the same Ticket");
    assert.equal(await page.title(), "T-1 · Fix the build \u00b7 console-test");
    await page.goBack();
    await page.waitForFunction(() => document.title === "Main \u00b7 console-test");
    assert.equal(hashOf(page), "#/main", "Back returns to the view before");
    await page.goForward();
    await page.waitForFunction(() => document.title === "T-1 · Fix the build \u00b7 console-test");
    assert.equal(hashOf(page), "#/ticket/T1");
  } finally {
    await context.close();
  }
});

test("a pasted Ticket fragment opens that Ticket; an unknown one opens Main once and is not asked for again", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  try {
    await page.evaluate(() => (location.hash = "#/ticket/T2"));
    await page.waitForSelector(T2);
    await page.waitForFunction(() => document.title === "T-2 · Write the notes \u00b7 console-test");
    const before = await page.evaluate(() => history.length);
    await page.evaluate(() => (location.hash = "#/ticket/nope"));
    await page.waitForFunction(() => location.hash === "#/main");
    assert.equal(await page.title(), "Main \u00b7 console-test");
    assert.equal(await page.evaluate(() => history.length), before + 1, "normalizing the fragment replaces the typed entry");
    // Another view opened and drawn after the fallback: had the page kept asking for the unknown Ticket, it would have.
    await page.click(".left-tickets");
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    await page.waitForSelector(T1);
    assert.deepEqual(asked.filter((path) => path === "/api/tickets/nope"), ["/api/tickets/nope"], "asked once");
  } finally {
    await context.close();
  }
});

test("a reload while the host fails keeps the Ticket's address, and the next reload opens the Ticket", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    // The host's Ticket reads fail as a host that is down or restarting answers them; the page itself still loads.
    await page.route(/\/api\/tickets(\/|\?|$)/, (route) => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
    const failed = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/tickets/T1" && response.status() === 503);
    await page.evaluate(() => {
      history.replaceState(null, "", "#/ticket/T1");
      location.reload();
    });
    await failed;
    // The view opened is the Ticket the address names, with its tab, though nothing about it could be read.
    await page.waitForSelector('.conv[data-view="ticket:T1"]', { state: "attached" });
    assert.equal(hashOf(page), "#/ticket/T1", "a failed read does not rewrite the address to Main");
    await page.unroute(/\/api\/tickets(\/|\?|$)/);
    await page.reload();
    await page.waitForSelector(T1);
    await page.waitForFunction(() => document.title === "T-1 · Fix the build \u00b7 console-test");
    assert.equal(hashOf(page), "#/ticket/T1");
  } finally {
    await context.close();
  }
});
