// Slash commands in the console's composer: `/` at the start of the draft opens the command menu, typing filters it,
// Escape closes it, Enter or a click chooses; /compact compacts the open conversation, its line in the transcript shows
// it running (with a Stop) and how it ended, and nothing typed as a command reaches Main. A message that only mentions a
// command is sent as before. The menu and the lines keep the look rules (look.ts) at desktop and phone width.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP_RULES, measureLook, PHONE_RULES, type LookRules } from "./look.ts";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer, type FakeEntry } from "./page.ts";

const answer: FakeEntry = {
  id: "a1",
  at: 2_000_000,
  kind: "assistant",
  text: "answer",
  model: "test/model",
  thinkingLevel: "low",
  usage: { input: 1200, output: 300, cacheRead: 823_000, cacheWrite: 0, totalTokens: 824_500, cost: 0.19 },
};

const FIELD = '.composer[data-view="main"] .composer-input';
const MENU = '.composer[data-view="main"] .command-menu';
const ECHO = '.conv[data-view="main"] .echo';

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  const ticket = (ticketId: string, title: string) => ({ ticketId, title, status: "working", updatedAt: Date.now() });
  server = await startConsole({ tickets: [ticket("T1", "Fix the build"), ticket("T2", "Tidy the docs")], entries: { main: [{ id: "u1", at: 1_000_000, kind: "user", text: "how much?" }, answer] } });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const fieldValue = (page: Page) => page.$eval(FIELD, (field) => (field as HTMLTextAreaElement).value);
const options = (page: Page) => page.$$eval(`${MENU} [role=option] .command-name`, (names) => names.map((name) => name.textContent));

/** The look rules broken on the page as it stands, as lines; empty when it keeps them all. */
async function lookBroken(page: Page, rules: LookRules): Promise<string[]> {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const report = await page.evaluate(measureLook, rules);
  return [...report.contrast, ...report.type, ...report.spacing, ...report.targets, ...report.overflow, ...report.unnamed, ...report.liveRegions];
}

test("typing /comp lists /compact with its words and cost; Escape closes it; Enter inserts it; /compact runs, shows progress, then tokens before and after", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await page.click(FIELD);
    await page.keyboard.type("/comp");
    await page.waitForSelector(MENU);
    assert.deepEqual(await options(page), ["/compact"]);
    assert.equal(await page.textContent(`${MENU} .command-args`), "[남길 내용]");
    assert.match((await page.textContent(`${MENU} [aria-selected=true] .command-note`)) ?? "", /모델 없이/, "Main's cost note shows on the highlighted row");
    assert.match((await page.getAttribute(FIELD, "aria-activedescendant")) ?? "", /command-menu/);

    await page.keyboard.press("Escape");
    await page.waitForSelector(MENU, { state: "detached" });
    assert.equal(await fieldValue(page), "/comp", "Escape closes the menu and keeps the draft");
    await page.keyboard.type("a");
    await page.waitForSelector(MENU);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    assert.equal(await fieldValue(page), "/compact ", "Enter on a command that takes words inserts it");
    await page.waitForSelector(MENU, { state: "detached" });

    server.compaction.hold();
    await page.keyboard.type("keep the invoice range");
    await page.keyboard.press("Enter");
    await page.waitForSelector(`${ECHO}.echo-compact[data-phase=running] >> text=Main 대화를 압축하는 중`);
    assert.equal(await page.textContent(`${ECHO} .echo-typed`), "/compact keep the invoice range");
    assert.match((await page.textContent(`${ECHO} .echo-cost`)) ?? "", /모델 없이/, "the cost note stays while it runs");
    assert.ok(await page.isVisible(`${ECHO} .echo-stop`), "a running compaction can be stopped");
    assert.equal(await fieldValue(page), "", "the draft empties");

    server.compaction.release();
    await page.waitForSelector(`${ECHO}[data-phase=done] >> text=압축했습니다: 823,000 토큰 → 82,300 토큰, 2.5초`);
    assert.equal(await page.locator(`${ECHO} .echo-stop`).count(), 0);
    assert.deepEqual(server.sent, [], "nothing typed as a command reached Main");
    assert.equal(server.compacted.length, 1, "one request");
    assert.deepEqual({ ...(server.compacted[0] as object), requestId: "id" }, { conversation: "main", requestId: "id", instructions: "keep the invoice range" });
  } finally {
    await context.close();
  }
});

test("a running /compact stops on its Stop, and its line says so", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    server.compaction.hold();
    await page.fill(FIELD, "/compact");
    await page.press(FIELD, "Enter");
    assert.equal(await fieldValue(page), "/compact ");
    await page.press(FIELD, "Enter");
    await page.click(`${ECHO}[data-phase=running] .echo-stop`);
    await page.waitForSelector(`${ECHO}[data-phase=done] >> text=압축을 중단했습니다`);
    assert.deepEqual(server.sent, []);
  } finally {
    server.compaction.release();
    await context.close();
  }
});

test("/clear asks the host for a new Main session, sends nothing, and the reset the core writes draws a divider", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    const before = server.sent.length;
    await page.fill(FIELD, "/clear");
    await page.press(FIELD, "Enter");
    await page.waitForSelector(".status-line >> text=Main이 작업 중이라 다음 단계에서 세션을 초기화합니다");
    assert.equal(server.cleared.length, 1, "one request to the host");
    assert.deepEqual(server.sent.slice(before), [], "the command never reaches Main as a message");
    assert.equal(await page.locator(ECHO).count(), 0, "no command line of its own: the divider is the transcript's");

    // What the core writes when the reset lands, as the follow hands it over: the divider, with the history before it kept.
    server.push("main", [{ id: "r1", at: 3_000_000, kind: "reset", text: "" }]);
    await page.waitForSelector('.conv[data-view="main"] .row.divider >> text=세션 초기화');
    assert.match((await page.textContent('.conv[data-view="main"]')) ?? "", /how much\?/, "the rows before the divider stay");
  } finally {
    await context.close();
  }
});

test("a message that starts with text, or with a path, is sent as before and opens no menu", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    const before = server.sent.length;
    await page.click(FIELD);
    await page.keyboard.type("hello /compact");
    assert.equal(await page.locator(MENU).count(), 0);
    await page.keyboard.press("Enter");
    await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLTextAreaElement).value === "", FIELD);
    await page.fill(FIELD, "/tmp/notes.md 읽어줘");
    await page.press(FIELD, "Enter");
    await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLTextAreaElement).value === "", FIELD);
    assert.deepEqual(server.sent.slice(before).map((each) => (each.body as { text: string }).text), ["hello /compact", "/tmp/notes.md 읽어줘"]);
    assert.equal(await page.locator(ECHO).count(), 0, "no command ran");
  } finally {
    await context.close();
  }
});

test("a menu left open in one Ticket is closed when its view comes back, with the draft kept", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  const field = (id: string) => `.composer[data-view="ticket:${id}"] .composer-input`;
  const menu = (id: string) => `.composer[data-view="ticket:${id}"] .command-menu`;
  try {
    await page.click(field("T1"));
    await page.keyboard.type("/comp");
    await page.waitForSelector(menu("T1"));
    await page.evaluate(() => void (location.hash = "#/ticket/T2"));
    await page.waitForSelector(field("T2"));
    assert.equal(await page.locator(".command-menu").count(), 0, "T2's composer opens nothing");
    await page.evaluate(() => void (location.hash = "#/ticket/T1"));
    await page.waitForSelector(field("T1"));
    assert.equal(await page.$eval(field("T1"), (node) => (node as HTMLTextAreaElement).value), "/comp", "the draft is kept");
    assert.equal(await page.locator(menu("T1")).count(), 0, "the menu opens only on the next key");
  } finally {
    await context.close();
  }
});

for (const [viewport, rules, colorScheme] of [
  [{ width: 1440, height: 900 }, DESKTOP_RULES, "light"],
  [DESKTOP, DESKTOP_RULES, "dark"],
  [PHONE, PHONE_RULES, "light"],
  [PHONE, PHONE_RULES, "dark"],
] as const) {
  test(`${viewport.width} wide, ${colorScheme}: / lists every command, a click on /help runs it, and the menu, /help's and /session's lines keep the look rules`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport, { colorScheme });
    try {
      if (viewport.width <= 720) await page.click(".drawer-right-toggle");
      await page.click(FIELD);
      await page.keyboard.type("/");
      await page.waitForSelector(MENU);
      assert.deepEqual(await options(page), ["/compact", "/clear", "/model", "/thinking", "/copy", "/session", "/help"]);
      const box = await page.locator(MENU).boundingBox();
      assert.ok(box !== null && box.x >= 0 && box.x + box.width <= viewport.width, "the menu fits the width");
      const broken = await lookBroken(page, rules);
      await page.click(`${MENU} [role=option]:has-text("/help")`);
      await page.waitForSelector(`${ECHO}.echo-help >> text=/compact [남길 내용]`);
      assert.equal(await page.locator(MENU).count(), 0);
      assert.equal(await fieldValue(page), "");
      await page.fill(FIELD, "/session");
      await page.press(FIELD, "Enter");
      await page.waitForSelector(`${ECHO}.echo-session >> text=대화 크기`);
      broken.push(...(await lookBroken(page, rules)));
      assert.deepEqual(broken, []);
    } finally {
      await context.close();
    }
  });
}
