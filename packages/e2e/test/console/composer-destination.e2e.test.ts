// The composer names one destination (#147): the chip says where the text goes now and a click switches it, with the
// label naming the same place. A Stopped Ticket's composer sends to Main, cannot switch, and says why;
// a message about a Ticket a messenger started reaches Main in the console's own Thread, naming the Ticket, instead of
// a refusal. Checked in Chrome at 1280 and 390 wide.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer, type FakeEntry } from "./page.ts";

const NOW = Date.now();
const said = (prefix: string): FakeEntry[] => [{ id: `${prefix}.1`, at: NOW - 60_000, kind: "user", text: `${prefix}: run the tests` }];

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW },
      { ticketId: "T2", title: "Write the notes", status: "working", updatedAt: NOW - 1000 },
      { ticketId: "T5", title: "Answer the forge issue", status: "stopped", updatedAt: NOW - 2000, source: "forge" },
    ],
    entries: { main: said("main"), T1: said("one"), T2: said("two"), T5: said("five") },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const composer = (id: string) => `.composer[data-view="ticket:${id}"]`;
async function words(page: Page, id: string) {
  const box = composer(id);
  return {
    chip: await page.inputValue(`${box} .recipient-select`),
    disabled: await page.isDisabled(`${box} .recipient-select`),
    label: await page.textContent(`${box} .composer-label`),
    hint: await page.textContent(`${box} .composer-hints`),
    note: (await page.isVisible(`${box} .composer-note`)) ? await page.textContent(`${box} .composer-note`) : undefined,
  };
}

test("a working Ticket's chip names where the text goes, and a click moves it and the label with it", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, DESKTOP);
  try {
    await page.waitForSelector(`${composer("T1")} .recipient-select`, { state: "attached" });
    await page.locator(`${composer("T1")} .composer-hints`).filter({ hasText: "queue" }).waitFor();
    const executor = await words(page, "T1");
    assert.deepEqual([executor.chip, executor.disabled, executor.label, executor.note], ["ticket", false, "이 Ticket의 Executor에게", undefined]);
    assert.match(executor.hint ?? "", /Enter queue로 보내기/);
    const before = server.sent.length;
    const url = page.url();
    await page.selectOption(`${composer("T1")} .recipient-select`, "main");
    assert.equal(server.sent.length, before, "selecting never sends");
    assert.equal(page.url(), url, "selecting never navigates");
    const main = await words(page, "T1");
    assert.deepEqual([main.chip, main.disabled, main.label], ["main", false, "Main에게 (이 Ticket에 대해)"]);
    assert.match(main.hint ?? "", /Enter queue로 보내기/);
  } finally {
    await context.close();
  }
});

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: a Stopped Ticket a messenger started sends to Main in the console's Thread, naming it, with no refusal`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T5`, viewport);
    try {
      await page.waitForSelector(`${composer("T5")} .composer-note`);
      const stopped = await words(page, "T5");
      assert.deepEqual(
        [stopped.chip, stopped.disabled, stopped.label, stopped.note],
        ["main", true, "Main에게 (이 Ticket에 대해)", "중지된 Ticket은 다시 열리지 않습니다. 메시지는 Main으로 갑니다."],
      );
      // The longer chip still fits the composer's line at this width.
      assert.equal(await page.$eval(`${composer("T5")} .composer-foot`, (foot) => foot.scrollWidth <= foot.clientWidth), true, "the foot does not overflow");
      const before = server.sent.length;
      await page.fill(`${composer("T5")} .composer-input`, `why did it stop? (${name})`);
      await page.press(`${composer("T5")} .composer-input`, "Enter");
      await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLTextAreaElement).value === "", `${composer("T5")} .composer-input`);
      const sent = server.sent.slice(before) as { route: string; body: { threadKeys: string[]; text: string } }[];
      assert.deepEqual(
        sent.map((each) => [each.route, each.body.threadKeys, each.body.text]),
        [["say", ["user:home"], `About Ticket T5:\nwhy did it stop? (${name})`]],
      );
      assert.equal(await page.textContent(`${composer("T5")} .composer-error`), "", "no refusal shown");
    } finally {
      await context.close();
    }
  });
}

test("stopping a Ticket from its view turns its composer to Main, and a message then reaches Main in the Ticket's Thread", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T2`, DESKTOP);
  try {
    await page.waitForSelector(".ticket-head .ticket-stop");
    assert.equal((await words(page, "T2")).chip, "ticket");
    await page.click(".ticket-head .ticket-stop");
    await page.click(".ticket-head .ticket-stop-confirm");
    await page.waitForSelector(`${composer("T2")} .composer-note`);
    const stopped = await words(page, "T2");
    assert.deepEqual([stopped.chip, stopped.disabled], ["main", true]);
    const before = server.sent.length;
    await page.fill(`${composer("T2")} .composer-input`, "what was left?");
    await page.press(`${composer("T2")} .composer-input`, "Enter");
    await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLTextAreaElement).value === "", `${composer("T2")} .composer-input`);
    const sent = server.sent.slice(before) as { route: string; body: { threadKeys: string[]; text: string } }[];
    assert.deepEqual(sent.map((each) => [each.route, each.body.threadKeys, each.body.text]), [["say", ["user:t-T2"], "what was left?"]]);
  } finally {
    await context.close();
  }
});
