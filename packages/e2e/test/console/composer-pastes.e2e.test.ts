// A long paste in a composer: the field stays readable, the paste waits beside it as a chip, and it is sent after what the
// person wrote. The chip's own control puts it back into the field for the times they would rather edit it there.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, MAIN_IN_RIGHT, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

const NOW = Date.now();
// A log of the shape a person pastes: long enough to drown the field, and recognisable in what reaches the core.
const LOG = Array.from({ length: 40 }, (_, i) => `2026-12-12T20:${String(i).padStart(2, "0")}:00Z INFO step ${i + 1} finished`).join("\n");

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW }],
    entries: { main: [{ id: "m1", at: NOW, kind: "user", text: "main entry 1" }], T1: [] },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const composer = (page: Page, view = "main") => page.locator(`.composer[data-view="${view}"]`);
const field = (page: Page, view = "main") => composer(page, view).locator(".composer-input");
const chips = (page: Page, view = "main") => composer(page, view).locator(".composer-paste");

/** Pastes `text` into that composer's field, as a clipboard carrying plain text does. */
async function pasteText(page: Page, text: string, view = "main"): Promise<void> {
  await field(page, view).evaluate((node, value) => {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", value);
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, text);
}

/** The text of the next `/api/say` the fake core takes. */
async function sentText(page: Page, from: number): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const say = server.sent.slice(from).find((entry) => entry.route === "say");
    if (say !== undefined) return (say.body as { text?: string }).text ?? "";
    await page.waitForTimeout(50);
  }
  assert.fail("no /api/say reached the core");
}

test("a long paste waits beside the field, and the message it is sent in ends with it", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const input = field(page);
    await input.fill("이 로그 봐줘");
    await pasteText(page, LOG);
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 1);
    assert.equal(await input.inputValue(), "이 로그 봐줘", "the field keeps what the person wrote, not forty lines of log");
    assert.match((await chips(page).first().textContent()) ?? "", /붙여넣은 텍스트 · \d[\d,]*자/, "the chip says what it holds");
    const before = server.sent.length;
    await composer(page).locator(".composer-send").click();
    const text = await sentText(page, before);
    assert.equal(text, `이 로그 봐줘\n\n${LOG}`, "the message carries the words and then the paste");
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 0);
    assert.equal(await chips(page).count(), 0, "the paste went with the message");
  } finally {
    await context.close();
  }
});

test("the chip's own control puts the paste back into the field", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const input = field(page);
    await pasteText(page, LOG);
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 1);
    await chips(page).first().locator(".paste-take").click();
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 0);
    assert.equal(await input.inputValue(), LOG, "the whole paste is in the field now, to be edited there");
    assert.equal(await chips(page).count(), 0, "and it is no longer waiting beside it");
  } finally {
    await context.close();
  }
});

test("a short paste is left to the field, and the chip's remove control drops a held one", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const input = field(page);
    // A synthetic clipboard event carries no default action, so what is asserted here is that the page keeps its hands off a
    // short paste: it is the browser's to put in the field, as it always was.
    await pasteText(page, "짧은 붙여넣기");
    await page.waitForTimeout(250);
    assert.equal(await chips(page).count(), 0, "a short paste gets no chip");
    await input.fill("짧은 붙여넣기");
    await pasteText(page, LOG);
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 1);
    await chips(page).first().locator(".paste-remove").click();
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 0);
    assert.equal(await input.inputValue(), "짧은 붙여넣기", "the words the person wrote stay; the paste is gone");
  } finally {
    await context.close();
  }
});

test("on a phone the chip and its controls stay inside the composer", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE);
  try {
    await composer(page, "ticket:T1").getByRole("combobox", { name: "받는 대상" }).selectOption("main");
    await field(page, "ticket:T1").fill("로그 봐줘");
    await pasteText(page, LOG, "ticket:T1");
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="ticket:T1"] .composer-paste').length === 1);
    const chip = await chips(page, "ticket:T1").first().boundingBox();
    const box = await composer(page, "ticket:T1").boundingBox();
    assert.ok(chip !== null && box !== null && chip.x >= box.x && chip.x + chip.width <= box.x + box.width + 0.5, "the chip fits the composer");
    assert.ok(chip !== null && chip.x >= 0 && chip.x + chip.width <= PHONE.width, "and the screen");
    for (const selector of [".paste-take", ".paste-remove"]) {
      const control = await chips(page, "ticket:T1").first().locator(selector).boundingBox();
      assert.ok(control !== null && control.height >= 44, `${selector} is a phone target: ${JSON.stringify(control)}`);
    }
  } finally {
    await context.close();
  }
});

test("a message that is only a paste is still a message", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    await pasteText(page, LOG);
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 1);
    assert.equal(await field(page).inputValue(), "", "nothing was typed");
    assert.equal(await composer(page).locator(".composer-send").isDisabled(), false, "and the arrow is still the way to send it");
    const before = server.sent.length;
    await composer(page).locator(".composer-send").click();
    assert.equal(await sentText(page, before), LOG, "the paste is the whole message");
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 0);
  } finally {
    await context.close();
  }
});

test("sending in one tab cannot erase another tab's unsent log on reload", async () => {
  const url = `${server.url}#/main`;
  const { context, page } = await openConsole(browser, url, DESKTOP);
  try {
    const other = await context.newPage();
    await other.goto(url);
    await field(other).waitFor();
    await pasteText(page, LOG);
    await chips(page).waitFor();
    await field(other).fill("other instruction");
    await pasteText(other, `unsent ${LOG}`);
    await chips(other).waitFor();
    await field(page).fill("my instruction");
    await other.reload();
    await field(other).waitFor();
    assert.equal(await field(other).inputValue(), "other instruction");
    const before = server.sent.length;
    await composer(page).locator(".composer-send").click();
    assert.equal(await sentText(page, before), `my instruction\n\n${LOG}`);
    await chips(page).waitFor({ state: "detached" });
    await page.reload();
    await field(page).waitFor();
    assert.equal(await chips(page).count(), 0);
    assert.equal(await field(page).inputValue(), "");
    await other.reload();
    await field(other).waitFor();
    assert.equal(await chips(other).count(), 1);
    assert.equal(await field(other).inputValue(), "other instruction");
    await field(other).fill("");
    await chips(other).locator(".paste-take").click();
    assert.equal(await field(other).inputValue(), `unsent ${LOG}`);
  } finally {
    await context.close();
  }
});

test("a full draft store warns and keeps the unsaved log available", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    await field(page).fill("draft");
    await pasteText(page, `saved ${LOG}`);
    await page.evaluate(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (value.length > 1000) throw new DOMException("full", "QuotaExceededError");
        save.call(this, key, value);
      };
    });
    await pasteText(page, LOG);
    await chips(page).nth(1).waitFor();
    assert.match(await composer(page).locator(".composer-error").textContent() ?? "", /저장/);
    const before = server.sent.length;
    await composer(page).locator(".composer-send").click();
    assert.equal(await sentText(page, before), `draft\n\nsaved ${LOG}\n\n${LOG}`);
    await chips(page).first().waitFor({ state: "detached" });
    await page.reload();
    await field(page).waitFor();
    assert.equal(await chips(page).count(), 0);
  } finally {
    await context.close();
  }
});

test("a phone reload restores held logs in order until the send succeeds", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
  try {
    await field(page).fill("draft");
    await pasteText(page, LOG);
    await pasteText(page, `second ${LOG}`);
    await chips(page).nth(1).waitFor();
    await page.reload();
    assert.equal(await field(page).inputValue(), "draft");
    assert.equal(await chips(page).count(), 2);
    await page.route("**/api/say", (route) => route.fulfill({ status: 413, json: { message: "too large" } }), { times: 1 });
    await composer(page).locator(".composer-send").click();
    await composer(page).locator(".composer-error").filter({ hasText: "too large" }).waitFor();
    await page.reload();
    assert.equal(await field(page).inputValue(), "draft");
    assert.equal(await chips(page).count(), 2);
    const before = server.sent.length;
    await composer(page).locator(".composer-send").click();
    assert.equal(await sentText(page, before), `draft\n\n${LOG}\n\nsecond ${LOG}`);
    await chips(page).first().waitFor({ state: "detached" });
    await page.reload();
    assert.equal(await field(page).inputValue(), "");
    assert.equal(await chips(page).count(), 0);
  } finally {
    await context.close();
  }
});

for (const material of ["image", "log"]) {
  test(`switching to an answer refuses a held ${material} on both send keys`, async () => {
    const waiting = await startConsole({
      tickets: [{ ticketId: "Q1", title: "Which way?", status: "blocked", updatedAt: NOW, questions: [{ id: "q1", text: "어느 쪽으로 갈까요?", blocking: true, askedAt: NOW }] }],
      entries: { Q1: [] },
    });
    const { context, page } = await openConsole(browser, `${waiting.url}#/ticket/Q1`, DESKTOP, { storage: MAIN_IN_RIGHT });
    try {
      const view = "ticket:Q1";
      const box = composer(page, view);
      const input = field(page, view);
      const held = box.locator(material === "image" ? ".composer-attachment" : ".composer-paste");
      await box.locator("select").selectOption("main");
      await input.fill("reply");
      if (material === "log") await pasteText(page, LOG, view);
      else await input.evaluate((node) => {
        const clipboard = new DataTransfer();
        clipboard.items.add(new File(["x"], "shot.png", { type: "image/png" }));
        node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
      });
      await held.waitFor();
      for (const key of ["Enter", "Alt+Enter"]) {
        await box.locator("select").selectOption("ticket");
        await input.press(key);
        await box.locator(".composer-error").filter({ hasText: material === "image" ? "이미지" : "텍스트" }).waitFor({ timeout: 3000 });
        await box.locator("select").selectOption("main");
        assert.equal(await input.inputValue(), material === "image" ? "reply [Image #1]" : "reply");
        assert.equal(await held.count(), 1);
        assert.equal(waiting.sent.length, 0);
      }
    } finally {
      await context.close();
      await waiting.close();
    }
  });
}

test("an answer to a question takes no held paste, and says so", async () => {
  // A Ticket whose Executor is waiting on a question: its composer answers that question, and an answer carries only the field.
  const waiting = await startConsole({
    tickets: [{ ticketId: "Q1", title: "Which way?", status: "blocked", updatedAt: NOW, questions: [{ id: "q1", text: "어느 쪽으로 갈까요?", blocking: true, askedAt: NOW }] }],
    entries: { Q1: [{ id: "q1-entry", at: NOW, kind: "user", text: "question asked" }] },
  });
  const { context, page } = await openConsole(browser, `${waiting.url}#/ticket/Q1`, DESKTOP);
  try {
    const composer = page.locator('.composer[data-view="ticket:Q1"]');
    await composer.locator(".composer-input").evaluate((node, text) => {
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", text);
      node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
    }, LOG);
    await page.waitForSelector('.composer[data-view="ticket:Q1"] .composer-error >> text=질문에 답할 때는');
    assert.equal(await composer.locator(".composer-paste").count(), 0, "a held paste would never reach the Executor with an answer");
    assert.equal(await composer.locator(".composer-input").inputValue(), "", "and the answer field is as the person left it");
  } finally {
    await context.close();
    await waiting.close();
  }
});

test("the chip's controls leave focus in the field, not on the page's body", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    await field(page).fill("로그 봐줘");
    await pasteText(page, LOG);
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 1);
    await chips(page).first().locator(".paste-take").click();
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("composer-input")), true, "taking a paste back lands in the field");
    await page.locator('.composer[data-view="main"] .composer-input').fill("다시");
    await pasteText(page, LOG);
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-paste').length === 1);
    await chips(page).first().locator(".paste-remove").click();
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("composer-input")), true, "and so does dropping one");
  } finally {
    await context.close();
  }
});
