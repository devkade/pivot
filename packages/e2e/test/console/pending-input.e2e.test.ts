// One message's own mode, and what it is waiting for, in a real browser: Option+Enter sends this message the other way
// than the setting, the row under the conversation says which one the host answered with, and the row goes only when the
// conversation holds the message. Checked at desktop and phone widths.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer, type FakeEntry } from "./page.ts";

const NOW = Date.now();
let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({ tickets: [], entries: { main: [] } });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

interface Caught {
  readonly body: Record<string, unknown>;
  answer: { status: number; body: unknown };
}

/** Answers every `/api/say` in this page, so a test decides both the acknowledgement and what the host says about it. */
async function sayRoutes(page: Page, answer: (body: Record<string, unknown>) => Caught["answer"]): Promise<Caught[]> {
  const caught: Caught[] = [];
  await page.route(/\/api\/say$/, async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    const held: Caught = { body, answer: { status: 200, body: {} } };
    caught.push(held);
    held.answer = answer(body);
    await route.fulfill({ status: held.answer.status, json: held.answer.body });
  });
  return caught;
}

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`a message's own mode and its waiting row at ${name} width`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    const seen: string[] = [];
    page.on("pageerror", (error) => seen.push(`pageerror: ${error.message}`));
    try {
      const caught = await sayRoutes(page, () => ({ status: 200, body: { result: "accepted", disposition: { kind: "main-session", candidates: [], started: [], delivered: [] }, inputMode: "steer" } }));
      const field = ".composer-input";
      await page.waitForSelector(field);

      // Enter takes the settings file's mode: the call names none.
      await page.fill(field, "as usual please");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector(".composer .pending-row") !== null);
      assert.deepEqual(caught[0]?.body, { text: "as usual please", clientMessageId: caught[0]?.body.clientMessageId }, "a plain Enter names no mode");

      // Option+Enter sends this one the other way, and the row says so, with the start of the message.
      await page.fill(field, "change the plan now");
      await page.keyboard.press("Alt+Enter");
      await page.waitForFunction(() => document.querySelectorAll(".composer .pending-row").length === 2);
      assert.equal(caught[1]?.body.mode, "other", "Option+Enter asks for the opposite of the setting");
      const rows = page.locator(".composer .pending-row");
      assert.equal(await rows.count(), 2, "each waiting message has its own row");
      assert.equal(await rows.last().getAttribute("data-mode"), "steer");
      assert.match((await rows.last().textContent()) ?? "", /Steering/);
      assert.match((await rows.last().textContent()) ?? "", /change the plan now/);
      assert.equal(await page.inputValue(field), "", "the field is emptied as a plain send empties it");

      // The conversation takes the second message: its row goes, and the first one keeps waiting.
      const arrived: FakeEntry[] = [{ id: "pending.1", at: NOW, kind: "user", text: "change the plan now" }];
      server.push("main", arrived);
      await page.waitForFunction(() => document.querySelectorAll(".composer .pending-row").length === 1);
      assert.match((await page.locator(".composer .pending-row").first().textContent()) ?? "", /as usual please/, "the other message is still waiting");

      const withdrawn: string[] = [];
      await page.route(/\/api\/withdraw$/, async (route) => {
        withdrawn.push(route.request().postDataJSON().clientMessageId);
        await route.fulfill({ json: { result: "withdrawn" } });
      });
      for (const text of ["two", "three", "four"]) {
        await page.fill(field, text);
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".composer-input")?.value === "");
      }
      const panel = page.locator(".composer .pending-rows");
      assert.equal(await panel.evaluate((list) => list.scrollHeight > list.clientHeight && list.clientHeight === 3 * list.children[0]!.clientHeight), true);
      await rows.last().locator(".pending-cancel").click();
      await rows.filter({ hasText: "four" }).waitFor({ state: "detached" });
      await page.fill(field, "draft");
      await rows.filter({ hasText: "three" }).locator(".pending-edit").click();
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".composer-input")?.value === "draft\nthree");
      assert.deepEqual(withdrawn, [caught[4]?.body.clientMessageId, caught[3]?.body.clientMessageId]);
      await rows.last().locator(".pending-cancel").click();
      await rows.filter({ hasText: "two" }).waitFor({ state: "detached" });
      assert.deepEqual(await rows.locator(".pending-text").allTextContents(), ["as usual please"]);

      // A refused send leaves no row behind: it says what went wrong instead.
      await page.unroute(/\/api\/say$/);
      await sayRoutes(page, () => ({ status: 503, body: { message: "Pivot is not open" } }));
      await page.fill(field, "lost in the post");
      await page.keyboard.press("Alt+Enter");
      await page.waitForFunction(() => (document.querySelector(".composer-error")?.textContent ?? "").includes("Pivot is not open"));
      assert.equal(await page.locator(".composer .pending-row").count(), 1, "a message that never arrived is not waiting");
      await rows.first().locator(".pending-cancel").click();
      await panel.waitFor({ state: "detached" });
      assert.deepEqual(seen, [], "the page reported no errors");
    } finally {
      await context.close();
    }
  });
}
