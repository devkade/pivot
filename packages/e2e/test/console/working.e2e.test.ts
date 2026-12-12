import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, PHONE, launchBrowser, openConsole, startConsole, type ConsoleServer } from "./page.ts";

// What a working session says, as the conversation's own indicator says it. A tab, a Ticket row and the sidebar's Main
// row carry a title and a state, never these words: only the transcript says what runs.
const WORKING_WORDS = /보내는 중|생각 중|도구 실행 중|대기 중|연결 끊김|전송 실패/;

/** The shells' marks that name a working session: none may exist outside the conversation. */
async function assertQuietShell(page: Page) {
  const labels = await page.locator('[role="tab"] [role="img"], .nav-item [role="img"], .lnav [role="img"]').evaluateAll((marks) => marks.map((mark) => mark.getAttribute("aria-label") ?? ""));
  assert.deepEqual(labels.filter((label) => WORKING_WORDS.test(label)), [], "no tab, Ticket row or Main row says a session is working");
}

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({ tickets: [{ ticketId: "T1", title: "Check a build", status: "working", updatedAt: 1000 }], entries: { main: [], T1: [] } });
  browser = await launchBrowser();
});
after(async () => { await browser?.close(); await server?.close(); });

for (const viewport of [DESKTOP, PHONE]) {
  test(`working feedback before text, through tools, in the conversation alone and reduced motion at ${viewport.width}`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    try {
      if (viewport === PHONE) await page.click(".drawer-left-toggle");
      await page.click(".sidebar .lnav, #phone-left .lnav");
      server.say.hold();
      await page.fill("textarea:visible", "Check now");
      await page.click('button[aria-label="보내기"]:visible');
      await page.waitForSelector(".conv-working:visible");
      assert.match((await page.locator(".conv-working:visible").textContent()) ?? "", /보내는 중/);
      await assertQuietShell(page);
      server.say.release();
      await page.waitForFunction(() => document.querySelector(".conv-working")?.textContent?.includes("응답 대기 중"));
      server.activity("main", { kind: "model", id: "run-1" });
      await page.waitForFunction(() => document.querySelector(".conv-working")?.textContent?.includes("생각 중"));
      const spinner = page.locator(".conv-working:visible .working-spinner");
      assert.notEqual(await spinner.evaluate((el) => getComputedStyle(el).animationName), "none");
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(await spinner.evaluate((el) => getComputedStyle(el).animationName), "none");
      server.activity("main", { kind: "tool", id: "tool-1", name: "bash" });
      await page.waitForFunction(() => document.querySelector(".conv-working")?.textContent?.includes("도구 실행 중: bash"));
      server.activity("main", { kind: "waiting", id: "tool-1", name: "bash" });
      await page.waitForFunction(() => document.querySelector(".conv-working")?.textContent?.includes("대기 중: bash"));
      server.activity("main", undefined);
      await page.waitForSelector(".conv-working", { state: "detached" });
      await page.goto(`${server.url}#/ticket/T1`);
      await page.waitForSelector('.composer[data-view="ticket:T1"] textarea');
      await page.fill('.composer[data-view="ticket:T1"] textarea', "Check again");
      await page.click('.composer[data-view="ticket:T1"] button[aria-label="보내기"]');
      await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-working');
      server.activity("T1", { kind: "tool", id: "exec-tool", name: "bash" });
      await page.waitForFunction(() => document.querySelector('.conv[data-view="ticket:T1"] .conv-working')?.textContent?.includes("bash"));
      await assertQuietShell(page);
      if (viewport === DESKTOP) {
        await page.click('[aria-label="Ticket 목록"]');
        await assertQuietShell(page);
      }
      await page.goto(`${server.url}#/main`);
      await page.waitForSelector('.conv[data-view="main"]');
      await assertQuietShell(page);
      await page.goto(`${server.url}#/ticket/T1`);
      await page.waitForFunction(() => document.querySelector('.conv[data-view="ticket:T1"] .conv-working')?.textContent?.includes("bash"));
      server.activity("T1", undefined);
      await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-working', { state: "detached" });
      await assertQuietShell(page);
    } finally { server.say.release(); await context.close(); }
  });
}

// The button a person presses holds its arrow while the message is out: dimmed and disabled, never turned. The
// conversation's own line says the work, and a second Enter while the first message is still out sends nothing.
for (const [view, key, route] of [["main", "main", "say"], ["a Ticket", "ticket:T1", "deliver"]] as const) {
  test(`${view}: Send holds its arrow while the message is out, and one message goes`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/${key === "main" ? "main" : "ticket/T1"}`, DESKTOP);
    const composer = `.composer[data-view="${key}"]`;
    const send = `${composer} .composer-send`;
    // What the page actually asked the host to send: counted as each request leaves, so a second one cannot hide behind
    // the gate the way a request the core never answers does.
    const posted: string[] = [];
    page.on("request", (each) => {
      if (each.method() === "POST" && each.url().endsWith(`/api/${route}`)) posted.push(each.url());
    });
    try {
      await page.waitForSelector(`${composer} .composer-input:visible`);
      server.say.hold();
      await page.fill(`${composer} .composer-input:visible`, "Check now");
      const before = server.sent.length;
      const request = page.waitForRequest((each) => each.url().endsWith(`/api/${route}`) && each.method() === "POST");
      await page.click(`${send}:visible`);
      await request;
      await page.waitForFunction((selector) => (document.querySelector<HTMLButtonElement>(selector) as HTMLButtonElement | null)?.disabled === true, send);
      assert.equal(await page.locator(`${send}:visible`).evaluate((el) => getComputedStyle(el).animationName), "none", "the send never turns while the message is out");
      assert.equal(await page.locator(`${composer} .composer-input:visible`).evaluate((el) => (el as HTMLTextAreaElement).readOnly), true, "the field holds the message it sent");
      // Enter on the field it still holds is the way a person would send twice; the busy state refuses it.
      await page.press(`${composer} .composer-input:visible`, "Enter");
      server.say.release();
      await page.waitForFunction((selector) => (document.querySelector<HTMLButtonElement>(selector) as HTMLButtonElement | null)?.disabled === false, send);
      assert.deepEqual(posted, [`${server.url}api/${route}`], "a second Enter while the message is out sends nothing");
      assert.equal(server.sent.length, before + 1, "the host took one message");
      assert.equal(await page.locator(`${send}:visible`).evaluate((el) => getComputedStyle(el).animationName), "none", "nor when the send is done");
    } finally { server.say.release(); await context.close(); }
  });
}

test("a failed send becomes an inline error rather than a permanent spinner", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, PHONE);
  try {
    await page.route("**/api/say", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Unavailable" }) }));
    await page.click(".drawer-left-toggle");
    await page.click(".sidebar .lnav, #phone-left .lnav");
    await page.fill("textarea:visible", "Try this");
    await page.click('button[aria-label="보내기"]:visible');
    await page.waitForSelector('.conv-working[data-state="error"]:visible');
    assert.match((await page.locator(".conv-working:visible").textContent()) ?? "", /전송 실패: Unavailable/);
    assert.equal(await page.locator(".conv-working .working-spinner").count(), 0);
  } finally { await context.close(); }
});
