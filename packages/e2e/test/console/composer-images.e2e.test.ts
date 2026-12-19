// A pasted picture in a composer: the message names it by `[Image #n]` where the person was writing, the picture waits
// beside the field as a tile, and it travels with the message as bytes. A Ticket's Executor cannot take one yet, so that
// composer says so instead of dropping it. Checked in Chrome at 1280 and 390 wide.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, MAIN_IN_RIGHT, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

const NOW = Date.now();
// A 300×300 PNG: big enough that the host's own intake accepts it (it refuses a picture under 200 px on its short edge),
// so what the page sends is a picture a running host would prepare and Main would receive.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAASwAAAEsCAIAAAD2HxkiAAACe0lEQVR42u3TMQ0AAAgEsZeDJtQhFQ1MLE2q4JJL9QCPIgGYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCCZUAUwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYETAgmBEwIJgRMCCYEE6oAJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCcGEEoAJwYSACcGEgAnBhIAJwYSACcGEgAnBhIAJwYSACcGEgAnBhIAJwYSACcGEgAnBhIAJwYSACcGEgAnBhIAJwYSACcGEgAnBhIAJwYSACcGEwM0C42pYc8RePNkAAAAASUVORK5CYII=";

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    images: true,
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW },
      { ticketId: "T2", title: "Write docs", status: "working", updatedAt: NOW },
    ],
    entries: {
      main: [{ id: "m1", at: NOW, kind: "user", text: "main entry 1" }],
      T1: [{ id: "b1", at: NOW, kind: "user", text: "build entry 1" }],
    },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

/** One composer, by the view it writes to: the desktop draws the Ticket's and Main's side by side. */
const composer = (page: Page, view: string) => page.locator(`.composer[data-view="${view}"]`);
const field = (page: Page, view = "main") => composer(page, view).locator(".composer-input");
const tiles = (page: Page, view = "main") => composer(page, view).locator(".composer-attachment");

/** Pastes one PNG named `name` into that composer's field, as a clipboard with a file in it does. */
async function pastePicture(page: Page, name: string, view = "main"): Promise<void> {
  await field(page, view).evaluate((node, { name, data }) => {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const clipboard = new DataTransfer();
    clipboard.items.add(new File([bytes], name, { type: "image/png" }));
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, { name, data: PNG });
}

test("a pasted picture is a label in the message and a tile beside it, and it travels with the message", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const input = field(page);
    await input.fill("이 화면 봐줘");
    await pastePicture(page, "shot.png");
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.composer[data-view="main"] .composer-input')?.value.endsWith("[Image #1]"));
    assert.equal(await input.inputValue(), "이 화면 봐줘 [Image #1]", "the label lands where the person was writing, spaced from their words");
    assert.equal(await tiles(page).count(), 1, "and the picture waits beside the field");
    assert.equal(await tiles(page).first().locator("img").getAttribute("alt"), "[Image #1]", "the tile names the label the message uses");
    const before = server.sent.length;
    await composer(page, "main").locator(".composer-send").click();
    await assertSent(page, before, 1);
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-attachment').length === 0);
    assert.equal(await tiles(page).count(), 0, "the sent message took its picture with it");
  } finally {
    await context.close();
  }
});

/** Waits until the fake core has taken a say carrying `count` pictures, and checks what it was handed. */
async function assertSent(page: Page, from: number, count: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const say = server.sent.slice(from).find((entry) => entry.route === "say");
    if (say !== undefined) {
      const body = say.body as { text?: string; images?: { data: string; mimeType: string }[] };
      assert.equal(body.images?.length, count, "the message carried its picture");
      assert.equal(body.images?.[0]?.mimeType, "image/png");
      assert.equal(body.images?.[0]?.data, PNG, "the bytes the host prepared the picture from");
      assert.match(body.text ?? "", /\[Image #1\]/, "and the text still names it");
      return;
    }
    await page.waitForTimeout(50);
  }
  assert.fail("no /api/say reached the core");
}

test("losing the Main response retries the same picture once, then a fresh send gets a new id", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const send = composer(page, "main").locator(".composer-send");
    const start = server.sent.length;
    await page.route("**/api/say", async (route) => {
      const answer = await route.fetch();
      assert.equal(answer.status(), 200);
      await route.abort();
    }, { times: 1 });
    await pastePicture(page, "first.png");
    await tiles(page).waitFor();
    await send.click();
    await composer(page, "main").locator(".composer-error").waitFor();
    await send.click();
    await tiles(page).waitFor({ state: "detached" });
    await pastePicture(page, "first.png");
    await tiles(page).waitFor();
    await send.click();
    await tiles(page).waitFor({ state: "detached" });
    const ids = server.sent.slice(start).map(({ body }) => (body as { triggerId: string }).triggerId);
    assert.equal(ids.length, 3);
    assert.ok(ids[0]);
    assert.equal(ids[1], ids[0]);
    assert.notEqual(ids[2], ids[0]);
  } finally {
    await context.close();
  }
});

test("two pictures are two labels, and taking one out leaves the other where the message names it", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const input = field(page);
    await pastePicture(page, "first.png");
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.composer[data-view="main"] .composer-input')?.value.includes("[Image #1]"));
    await pastePicture(page, "second.png");
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.composer[data-view="main"] .composer-input')?.value.includes("[Image #2]"));
    assert.equal(await input.inputValue(), "[Image #1] [Image #2]");
    assert.equal(await tiles(page).count(), 2);
    await composer(page, "main").locator(".composer-attachment").first().locator(".attachment-remove").click();
    assert.equal(await tiles(page).count(), 1, "one tile left");
    assert.equal(await tiles(page).first().locator("img").getAttribute("alt"), "[Image #1]", "the picture that is left is the message's first");
    assert.equal(await input.inputValue(), "[Image #1]", "and the words name the pictures that are actually sent, in the order they are sent");
    await pastePicture(page, "third.png");
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.composer[data-view="main"] .composer-input')?.value.includes("[Image #2]"));
    assert.equal(await input.inputValue(), "[Image #1] [Image #2]", "the next paste takes the next number");
  } finally {
    await context.close();
  }
});

test("a composer that sends to a Ticket's Executor says a picture goes to Main, and keeps the draft", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const recipient = composer(page, "ticket:T1").getByRole("combobox", { name: "받는 대상" });
    assert.equal(await recipient.inputValue(), "ticket", "this composer writes to the Executor");
    await field(page, "ticket:T1").fill("봐줘");
    await pastePicture(page, "shot.png", "ticket:T1");
    await page.waitForSelector('.composer[data-view="ticket:T1"] .composer-error >> text=이미지는 Main에게');
    assert.equal(await tiles(page, "ticket:T1").count(), 0, "nothing was attached");
    assert.equal(await field(page, "ticket:T1").inputValue(), "봐줘", "and the words the person wrote stay");
    await recipient.selectOption("main");
    await pastePicture(page, "shot.png", "ticket:T1");
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="ticket:T1"] .composer-attachment').length === 1);
    assert.equal(await field(page, "ticket:T1").inputValue(), "봐줘 [Image #1]", "switched to Main, the same paste is taken");
  } finally {
    await context.close();
  }
});

test("a delayed image read cannot overwrite either draft across a Ticket switch", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const first = field(page, "ticket:T1");
    const second = field(page, "ticket:T2");
    await composer(page, "ticket:T1").getByRole("combobox", { name: "받는 대상" }).selectOption("main");
    await first.fill("first draft");
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL = function (file) {
        FileReader.prototype.readAsDataURL = read;
        window.addEventListener("finish-read", () => {
          this.addEventListener("loadend", () => window.dispatchEvent(new Event("finished")));
          read.call(this, file);
        }, { once: true });
      };
    });
    await pastePicture(page, "late.png", "ticket:T1");
    await page.evaluate(() => { location.hash = "#/ticket/T2"; });
    await second.fill("second draft");
    await second.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 6));
    await page.evaluate(() => new Promise<void>((resolve) => {
      window.addEventListener("finished", () => resolve(), { once: true });
      window.dispatchEvent(new Event("finish-read"));
    }));
    assert.equal(await second.inputValue(), "second draft");
    assert.deepEqual(await second.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]), [2, 6]);
    assert.equal(await tiles(page, "ticket:T2").count(), 0);
    await page.evaluate(() => { location.hash = "#/ticket/T1"; });
    assert.equal(await first.inputValue(), "first draft");
    assert.equal(await tiles(page, "ticket:T1").count(), 0);
  } finally {
    await context.close();
  }
});

test("on a phone a tile keeps the target size and nothing reaches past the screen", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, PHONE);
  try {
    // A phone's Main composer lives in the drawer; the Ticket's own composer sends to Main once its chip is flipped.
    await composer(page, "ticket:T1").getByRole("combobox", { name: "받는 대상" }).selectOption("main");
    await field(page, "ticket:T1").fill("봐줘");
    await pastePicture(page, "shot.png", "ticket:T1");
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="ticket:T1"] .composer-attachment').length === 1);
    const remove = await composer(page, "ticket:T1").locator(".attachment-remove").boundingBox();
    assert.ok(remove !== null && remove.width >= 44 && remove.height >= 44, `the remove control is a phone target: ${JSON.stringify(remove)}`);
    const tile = await tiles(page, "ticket:T1").first().boundingBox();
    const box = await composer(page, "ticket:T1").boundingBox();
    assert.ok(tile !== null && box !== null && tile.x >= box.x && tile.x + tile.width <= box.x + box.width + 0.5, "the tile sits inside the composer");
    assert.ok(tile !== null && tile.x >= 0 && tile.x + tile.width <= PHONE.width, "and inside the screen");
  } finally {
    await context.close();
  }
});

test("a message carrying a picture is refused when the chip sends it to the Executor, and the composer keeps working", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  const recipient = () => composer(page, "ticket:T1").getByRole("combobox", { name: "받는 대상" });
  try {
    await recipient().selectOption("main");
    await field(page, "ticket:T1").fill("봐줘");
    await pastePicture(page, "shot.png", "ticket:T1");
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="ticket:T1"] .composer-attachment').length === 1);
    await recipient().selectOption("ticket");
    const before = server.sent.length;
    await composer(page, "ticket:T1").locator(".composer-send").click();
    await page.waitForSelector('.composer[data-view="ticket:T1"] .composer-error >> text=이미지는 Main에게');
    assert.equal(server.sent.length, before, "nothing went to the Executor with a picture it cannot carry");
    assert.equal(await field(page, "ticket:T1").getAttribute("readonly"), null, "and the field is not left read-only");
    assert.equal(await tiles(page, "ticket:T1").count(), 1, "the picture waits for a message that can take it");
    await recipient().selectOption("main");
    await composer(page, "ticket:T1").locator(".composer-send").click();
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="ticket:T1"] .composer-attachment').length === 0);
  } finally {
    await context.close();
  }
});

async function pasteBatch(page: Page, sizes: number[]) {
  await field(page).evaluate((node, { sizes, data }) => {
    const clipboard = new DataTransfer();
    for (const size of sizes) {
      const bytes = new Uint8Array(size * 1024 * 1024);
      bytes.set(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      clipboard.items.add(new File([bytes], `${size}.png`, { type: "image/png" }));
    }
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, { sizes, data: PNG });
}

for (const { name, first, next, count } of [
  { name: "the encoded total across pastes", first: [5], next: [5], count: 1 },
  { name: "one oversized picture", first: [], next: [1, 9], count: 1 },
  { name: "two pictures for one slot", first: [1, 1, 1], next: [1, 1], count: 4 },
]) {
  test(`the composer shows which paste was incomplete for ${name}`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
    try {
      if (first.length) {
        await pasteBatch(page, first);
        await tiles(page).nth(first.length - 1).waitFor();
      }
      await pasteBatch(page, next);
      const warning = composer(page, "main").locator(".composer-error");
      await warning.filter({ hasText: "이미지" }).waitFor({ timeout: 3000 });
      assert.ok(await warning.evaluate((node) => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth));
      assert.equal(await tiles(page).count(), count);
      assert.equal(await field(page).inputValue(), Array.from({ length: count }, (_, i) => `[Image #${i + 1}]`).join(" "));
    } finally {
      await context.close();
    }
  });
}

test("removing a tile during send leaves only the new picture for the next message", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  const before = server.sent.length;
  server.say.hold();
  try {
    await field(page).fill("original");
    await pastePicture(page, "one.png");
    await tiles(page).first().waitFor();
    await pastePicture(page, "two.png");
    await tiles(page).nth(1).waitFor();
    const started = page.waitForRequest("**/api/say");
    await field(page).press("Enter");
    await started;
    await tiles(page).first().locator(".attachment-remove").click();
    await pastePicture(page, "new.png");
    await tiles(page).nth(1).waitFor();
    server.say.release();
    await composer(page, "main").locator("textarea:not([readonly])").waitFor();
    await assertSent(page, before, 2);
    assert.equal(await tiles(page).count(), 1);
    assert.equal(await tiles(page).locator("img").getAttribute("title"), "new.png");
    assert.equal(await field(page).inputValue(), "[Image #1]");
    const next = server.sent.length;
    await field(page).press("Alt+Enter");
    await assertSent(page, next, 1);
    assert.equal((server.sent[next]?.body as { text: string } | undefined)?.text, "[Image #1]");
  } finally {
    server.say.release();
    await context.close();
  }
});

test("four pictures are one message's limit, and the fifth says so", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    await field(page, "main").fill("네 장");
    for (const name of ["a.png", "b.png", "c.png", "d.png"]) await pastePicture(page, name);
    await page.waitForFunction(() => document.querySelectorAll('.composer[data-view="main"] .composer-attachment').length === 4);
    await pastePicture(page, "e.png");
    await page.waitForSelector('.composer[data-view="main"] .composer-error >> text=이미지는 한 메시지에 4개까지');
    assert.equal(await tiles(page).count(), 4, "the fifth picture is refused, and the first four stay");
  } finally {
    await context.close();
  }
});
