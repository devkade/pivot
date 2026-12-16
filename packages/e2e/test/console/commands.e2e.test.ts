// Esc and the commands that act on the open conversation, in a real browser. Esc in Main's composer while Main works stops
// Main's run (POST /api/abort), as Esc does in Pi; Esc first closes the slash menu or an open picker, and Esc in a
// Ticket's composer stops nothing. /model and /thinking open their pickers, /copy puts the newest answer on the
// clipboard, /session writes what the page knows of the conversation. None of them is sent to Main.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer, type FakeEntry } from "./page.ts";

const NOW = Date.now();
const answer: FakeEntry = {
  id: "a1",
  at: NOW - 60_000,
  kind: "assistant",
  text: "**The build** is green.",
  model: "test/model",
  thinkingLevel: "low",
  usage: { input: 1200, output: 300, cacheRead: 823_000, cacheWrite: 0, totalTokens: 824_500, cost: 0.19 },
};
// A tool call with no result yet: Main is working.
const running: FakeEntry = { id: "t1", at: NOW - 1_000, kind: "tool_call", tool: "bash", args: '{"command":"sleep 60"}', callId: "c1" };

const MAIN_FIELD = '.composer[data-view="main"] .composer-input';
const ECHO = '.conv[data-view="main"] .echo';

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW }],
    activity: { main: { kind: "tool", id: "t1", name: "bash" } },
    entries: { main: [{ id: "u1", at: NOW - 90_000, kind: "user", text: "is it green?" }, answer, running], T1: [{ id: "x1", at: NOW - 5_000, kind: "tool_call", tool: "bash", args: "{}", callId: "c2" }] },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const settleRequests = (page: Page) => page.waitForTimeout(300);

test("Esc in Main's composer stops Main's run; the slash menu and an open picker close first; the composer shows no hint", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.waitForSelector('.conv[data-view="main"] .conv-working:not([hidden])');
    await page.click(MAIN_FIELD);
    assert.equal(await page.locator('.composer[data-view="main"] .composer-hints').count(), 0, "the composer carries no shortcut hint");
    assert.doesNotMatch((await page.textContent('.composer[data-view="main"]')) ?? "", /Esc 중지/, "the composer does not name Esc while Main works");

    await page.keyboard.type("/co");
    await page.waitForSelector(".command-menu");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".command-menu", { state: "detached" });
    await page.fill(MAIN_FIELD, "/model");
    await page.press(MAIN_FIELD, "Enter");
    await page.press(MAIN_FIELD, "Enter");
    await page.waitForSelector(".model-picker:not([hidden])");
    await page.press(MAIN_FIELD, "Escape");
    await page.waitForSelector(".model-picker", { state: "hidden" });
    await settleRequests(page);
    assert.deepEqual(server.aborted, [], "closing the menu and the picker stopped nothing");

    await page.focus(MAIN_FIELD);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".status-line >> text=Main의 실행을 멈췄습니다");
    assert.deepEqual(server.aborted, ["main"]);
    assert.deepEqual(server.sent, [], "no command reached Main");
  } finally {
    await context.close();
  }
});

test("Esc closes settings or the shortcuts sheet before it stops Main, and an IME's Escape stops nothing", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    const before = server.aborted.length;
    await page.waitForSelector('.conv[data-view="main"] .conv-working:not([hidden])');
    await page.click(MAIN_FIELD);
    await page.keyboard.press("Control+Comma");
    await page.waitForSelector(".settings-page", { state: "visible" });
    await page.keyboard.press("Escape");
    await page.waitForSelector(".settings-page", { state: "detached" });
    await page.focus(MAIN_FIELD);
    await page.keyboard.press("Control+Shift+Slash");
    await page.waitForSelector(".shortcuts-sheet", { state: "visible" });
    await page.keyboard.press("Escape");
    await page.waitForSelector(".shortcuts-sheet", { state: "hidden" });
    await page.$eval(MAIN_FIELD, (field) => {
      for (const init of [{ isComposing: true }, { keyCode: 229 }]) field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }));
    });
    await settleRequests(page);
    assert.equal(server.aborted.length, before, "settings, the sheet and a composing Escape stopped nothing");
    await page.focus(MAIN_FIELD);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".status-line >> text=Main의 실행을 멈췄습니다");
    assert.equal(server.aborted.length, before + 1);
  } finally {
    await context.close();
  }
});

test("Esc in a Ticket's composer stops nothing: a Ticket's only stop is its own button", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  try {
    const before = server.aborted.length;
    const field = '.composer[data-view="ticket:T1"] .composer-input';
    await page.click(field);
    await page.keyboard.press("Escape");
    await settleRequests(page);
    assert.equal(server.aborted.length, before);
    assert.deepEqual(server.stopped, []);
    assert.equal(await page.locator('.composer[data-view="ticket:T1"] .composer-hints').count(), 0, "the Ticket composer carries no shortcut hint");
    assert.doesNotMatch(((await page.textContent('.composer[data-view="ticket:T1"]')) ?? "").toLowerCase(), /esc 중지/, "a Ticket's composer does not mention Esc");
  } finally {
    await context.close();
  }
});

test("/thinking opens its picker, /copy copies the newest answer as written, /session writes the conversation's numbers", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(server.url).origin });
    await page.fill(MAIN_FIELD, "/thinking");
    await page.press(MAIN_FIELD, "Enter");
    await page.press(MAIN_FIELD, "Enter");
    await page.waitForSelector(".thinking-picker:not([hidden])");
    await page.press(MAIN_FIELD, "Escape");

    await page.fill(MAIN_FIELD, "/copy");
    await page.press(MAIN_FIELD, "Enter");
    await page.waitForSelector(".status-line >> text=마지막 답을 복사했습니다");
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "**The build** is green.");

    await page.fill(MAIN_FIELD, "/session");
    await page.press(MAIN_FIELD, "Enter");
    await page.waitForSelector(`${ECHO}.echo-session >> text=대화 크기: 약 823,000 토큰`);
    const lines = await page.$$eval(`${ECHO}.echo-session .echo-session-line`, (nodes) => nodes.map((node) => node.textContent));
    assert.match(lines[0] ?? "", /^Main · /);
    assert.equal(lines[1], "메시지: 사람 1 · 답 1 · 도구 1");
    assert.equal(lines[2], "토큰: 입력 1,200 · 출력 300 · 캐시 읽기 823,000 · 캐시 쓰기 0 · 비용 $0.190");
    assert.deepEqual(server.sent, []);
  } finally {
    await context.close();
  }
});
