// Stopping a Ticket from its own view (#152), on the desktop and the phone: Stop shows over a Ticket in flight only,
// asks once and says a Stopped Ticket never reopens, Cancel takes the question back, and the second press reaches the
// core's stop once, after which the view and the list read Stopped and Stop is gone.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer, type FakeEntry } from "./page.ts";

const NOW = Date.now();
const said = (prefix: string): FakeEntry[] => [{ id: `${prefix}.1`, at: NOW - 60_000, kind: "user", text: `${prefix}: run the tests` }];

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW, model: { provider: "test-provider", model: "requested-model" }, thinkingLevel: "high" },
      { ticketId: "T2", title: "Write the notes", status: "blocked", updatedAt: NOW - 1000 },
      { ticketId: "T3", title: "An earlier report", status: "completed", updatedAt: NOW - 86_400_000 },
    ],
    entries: { main: said("main"), T1: said("one"), T2: said("two"), T3: said("three") },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

for (const [name, viewport, id] of [["desktop", DESKTOP, "T1"], ["phone", PHONE, "T2"]] as const) {
  test(`${name}: a Ticket in flight stops from its view after one question, and then reads Stopped`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/${id}`, viewport);
    try {
      const head = ".ticket-head";
      await page.waitForSelector(`${head} .ticket-stop`);
      if (id === "T1") {
        assert.equal(await page.textContent(`${head} .ticket-model`), "test-provider/requested-model");
        assert.equal(await page.textContent(`${head} .ticket-thinking`), "thinking high");
      } else {
        assert.equal(await page.locator(`${head} .ticket-model`).count(), 0, "no model badge for a default Ticket");
        assert.equal(await page.locator(`${head} .ticket-thinking`).count(), 0, "no thinking badge either");
      }
      await page.click(`${head} .ticket-stop`);
      assert.equal(await page.isVisible(`${head} .ticket-stop`), false, "the question replaces the button");
      assert.equal(await page.textContent(`${head} .ticket-stop-why`), "중지한 Ticket은 다시 열리지 않습니다.");
      await page.click(`${head} .ticket-stop-cancel`);
      assert.deepEqual(server.stopped, [], "Cancel stops nothing");
      assert.equal(await page.isVisible(`${head} .ticket-stop-ask`), false);

      await page.click(`${head} .ticket-stop`);
      await page.click(`${head} .ticket-stop-confirm`);
      await page.waitForSelector(`.ticket-summary .ticket-status >> text=Stopped`);
      assert.deepEqual(server.stopped, [id], "one stop, of this Ticket");
      assert.equal(await page.isVisible(head), false, "the head above the transcript is gone");
      assert.equal(await page.isVisible(".ticket-stop"), false, "nothing left to stop");
      assert.equal(await page.textContent(".status-line"), "Ticket을 중지했습니다");
      if (name === "phone") await page.click(".drawer-left-toggle");
      await page.click(".left-tickets");
      const finished = page.locator(".nav-section-toggle:visible");
      if ((await finished.getAttribute("aria-expanded")) !== "true") await finished.click();
      const row = `.nav-item:visible[aria-label^="${id === "T1" ? "Fix the build" : "Write the notes"}, "]`;
      assert.match((await page.getAttribute(row, "aria-label")) ?? "", /, 중지됨, /, "the list reads Stopped");
    } finally {
      server.stopped.length = 0;
      await context.close();
    }
  });
}

test("an ended Ticket has no head and no Stop, and Main has no Ticket head", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T3`, DESKTOP);
  try {
    await page.waitForSelector(".ticket-summary .ticket-status >> text=Completed");
    assert.equal(await page.locator(".ticket-head:visible").count(), 0, "an ended Ticket has no head above its transcript");
    await page.goto(`${server.url}#/main`);
    await page.waitForSelector('.conv[data-view="main"] >> text=main: run the tests');
    assert.equal(await page.locator(".ticket-head:visible").count(), 0);
    assert.equal(await page.locator(".ticket-summary:visible").count(), 0, "Main has no summary either");
  } finally {
    await context.close();
  }
});

test("an older Ticket in flight, behind newer ones, shows its state and stops from its view", async () => {
  // Twenty newer ended Tickets fill the finished section's first page; the in-flight section is read whole (#149).
  const newer = Array.from({ length: 20 }, (_, i) => ({ ticketId: `N${i}`, title: `Newer ${i}`, status: "completed", updatedAt: NOW - i * 1000 }));
  const paged = await startConsole({
    tickets: [...newer, { ticketId: "T0", title: "An older Ticket", status: "working", updatedAt: NOW - 86_400_000 }],
    entries: { main: said("main"), T0: said("zero") },
  });
  const { context, page } = await openConsole(browser, `${paged.url}#/ticket/T0`, DESKTOP);
  try {
    const head = ".ticket-head";
    await page.waitForSelector(`${head} .ticket-status >> text=진행 중`);
    await page.click(`${head} .ticket-stop`);
    await page.click(`${head} .ticket-stop-confirm`);
    await page.waitForSelector(".ticket-summary .ticket-status >> text=Stopped");
    assert.deepEqual(paged.stopped, ["T0"]);
    assert.equal(await page.isVisible(head), false, "the head above the transcript is gone");
    assert.equal(await page.isVisible(".ticket-stop"), false, "nothing left to stop");
  } finally {
    await context.close();
    await paged.close();
  }
});
