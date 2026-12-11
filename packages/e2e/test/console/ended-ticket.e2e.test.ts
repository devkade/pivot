// An ended Ticket's view (#153) and its summary at the end of the transcript (#422), on the desktop and the phone: the
// outcome in a word, when it ended, how long it ran, its Assignments, what its answers cost, the outcome text and
// evidence sit after the last entry, where opening the Ticket lands on them; the head above the transcript is for a
// Ticket in flight. A Completed Ticket's composer says that sending reopens it, and sending does (decision D4); a
// Stopped one says it never reopens.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer, type FakeEntry } from "./page.ts";

const MINUTE = 60_000;
const STARTED = Date.now() - 6 * 60 * MINUTE;

function answers(prefix: string, costs: readonly (number | undefined)[]): FakeEntry[] {
  return costs.flatMap((cost, i) => [
    { id: `${prefix}.q${i}`, at: STARTED + (i * 2 + 1) * MINUTE, kind: "user", text: `${prefix} question ${i + 1}` },
    {
      id: `${prefix}.a${i}`,
      at: STARTED + (i * 2 + 2) * MINUTE,
      kind: "assistant",
      text: `${prefix} answer ${i + 1}`,
      ...(cost === undefined ? {} : { model: "test/model", usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost } }),
    },
  ]);
}

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  const done = { status: "completed", startedAt: STARTED, updatedAt: STARTED + 192 * MINUTE, assignments: 2 };
  server = await startConsole({
    tickets: [
      { ticketId: "T5", title: "Fix the build", ...done, outcome: { state: "ready", text: "The build passes again; the lockfile pins 1.3.0.", evidence: "pnpm test: 128 pass, 0 fail", endedAt: STARTED + 192 * MINUTE } },
      { ticketId: "T6", title: "Write the notes", ...done, outcome: { state: "ready", text: "The notes are written.", endedAt: STARTED + 192 * MINUTE } },
      { ticketId: "T7", title: "Rewrite the parser", status: "stopped", startedAt: STARTED, updatedAt: STARTED + 50 * MINUTE, assignments: 1 },
      { ticketId: "T8", title: "Tidy the docs", ...done, outcome: { state: "ready", text: "The first pass is done.", endedAt: STARTED + 192 * MINUTE } },
      { ticketId: "T9", title: "Format the outcome", ...done, outcome: { state: "ready", text: "**Fixed.**\n\n- one\n- <b>two</b>", endedAt: STARTED + 192 * MINUTE } },
    ],
    entries: { main: answers("main", [undefined]), T5: answers("five", [0.25, undefined, 0.5]), T6: answers("six", [0.1]), T7: answers("seven", [0.2]), T8: answers("eight", [0.1]), T9: answers("nine", [0.1]) },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

/** Whether `selector`'s box lies wholly inside the viewport: seen without scrolling. */
const inView = (page: Page, selector: string) =>
  page.locator(selector).evaluate((node) => {
    const box = node.getBoundingClientRect();
    return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight + 0.5 && box.left >= 0 && box.right <= innerWidth + 0.5;
  });
const label = (page: Page, id: string) => page.textContent(`.composer[data-view="ticket:${id}"] .composer-label`);

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: a Completed Ticket opens on its outcome, and its composer says that sending reopens it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T5`, viewport);
    try {
      await page.waitForSelector(".ticket-summary .ticket-facts >> text=Assignment 2개");
      assert.equal(await page.textContent(".ticket-summary .ticket-status"), "Completed");
      const facts = (await page.textContent(".ticket-summary .ticket-facts")) ?? "";
      assert.match(facts, / 종료 · 3시간 12분 실행 · Assignment 2개 · \$0\.750$/, "two answers with usage, one without, every entry loaded");
      assert.equal(await page.textContent(".ticket-summary .ticket-outcome"), "The build passes again; the lockfile pins 1.3.0.");
      for (const part of [".ticket-summary .ticket-status", ".ticket-summary .ticket-facts", ".ticket-summary .ticket-outcome", ".ticket-summary .ticket-evidence > summary"]) assert.ok(await inView(page, part), `${part} shows without scrolling`);
      assert.equal(await page.locator(".ticket-head:visible").count(), 0, "an ended Ticket has no head above its transcript");
      assert.equal(await page.locator(".ticket-summary").count(), 1, "the summary appears once");
      await page.click(".ticket-summary .ticket-evidence > summary");
      assert.equal(await page.textContent(".ticket-summary .ticket-evidence .code"), "pnpm test: 128 pass, 0 fail");
      assert.equal(await label(page, "T5"), "이 Ticket의 Executor에게 (보내면 Ticket이 다시 열립니다)");
    } finally {
      await context.close();
    }
  });

  test(`${name}: a Stopped Ticket's summary uses its last activity as its end, and says it never reopens`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T7`, viewport);
    try {
      await page.waitForSelector(".ticket-summary .ticket-facts >> text=50분 실행");
      assert.equal(await page.textContent(".ticket-summary .ticket-status"), "Stopped");
      assert.equal(await page.textContent(".ticket-summary .ticket-outcome"), "중지된 Ticket입니다. 다시 열리지 않습니다.");
      assert.equal(await page.isVisible(".ticket-summary .ticket-evidence"), false, "no evidence to show");
      assert.equal(await page.isVisible(".ticket-head .ticket-stop"), false);
      // Its Executor never resumes, so its composer sends to Main and says why (#147).
      assert.equal(await label(page, "T7"), "Main에게 (이 Ticket에 대해)");
      assert.equal(await page.textContent('.composer[data-view="ticket:T7"] .composer-note'), "중지된 Ticket은 다시 열리지 않습니다. 메시지는 Main으로 갑니다.");
    } finally {
      await context.close();
    }
  });
}

test("an outcome written in Markdown is drawn as Markdown, and raw HTML in it stays text", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T9`, DESKTOP);
  try {
    await page.waitForSelector(".ticket-summary .ticket-outcome strong >> text=Fixed.");
    assert.deepEqual(await page.locator(".ticket-summary .ticket-outcome li").allTextContents(), ["one", "<b>two</b>"]);
    assert.equal(await page.locator(".ticket-summary .ticket-outcome b").count(), 0);
  } finally {
    await context.close();
  }
});

test("sending to a Completed Ticket resumes it: the status line says so, and the view reads it as working again", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T6`, DESKTOP);
  try {
    await page.waitForSelector(".ticket-summary .ticket-facts >> text=Assignment 2개");
    await page.fill('.composer[data-view="ticket:T6"] .composer-input', "one more section, please");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".status-line >> text=보냈고, 이 Ticket이 다시 열렸습니다");
    await page.waitForSelector(".ticket-head .ticket-status >> text=진행 중");
    assert.equal(await page.isVisible(".ticket-summary"), false, "a working Ticket has no summary");
    assert.equal(await page.isVisible(".ticket-head .ticket-stop"), true, "and can be stopped again");
    assert.equal(await label(page, "T6"), "이 Ticket의 Executor에게");
    assert.deepEqual(
      server.sent.filter((each) => each.route === "deliver").map((each) => (each.body as { text: string }).text),
      ["one more section, please"],
    );
  } finally {
    await context.close();
  }
});

test("a Ticket that resumes and ends again shows its new outcome, not the one read before it reopened", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T8`, DESKTOP);
  try {
    await page.waitForSelector(".ticket-summary .ticket-outcome >> text=The first pass is done.");
    await page.fill('.composer[data-view="ticket:T8"] .composer-input', "a second pass, please");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".ticket-head .ticket-status >> text=진행 중");
    // The second period ends with another outcome; Main's next entry has the page read the list again.
    const ended = Date.now();
    server.update("T8", { status: "completed", updatedAt: ended, assignments: 3, outcome: { state: "ready", text: "The second pass is done.", endedAt: ended } });
    server.push("main", [{ id: "main.next", at: ended, kind: "assistant", text: "T8 finished again" }]);
    await page.waitForSelector(".ticket-summary .ticket-status >> text=Completed");
    await page.waitForSelector(".ticket-summary .ticket-outcome >> text=The second pass is done.");
    assert.match((await page.textContent(".ticket-summary .ticket-facts")) ?? "", /Assignment 3개/);
  } finally {
    await context.close();
  }
});

test("an ended Ticket past the list's first page says in its composer that sending reopens it", async () => {
  // Twenty newer finished Tickets fill the finished section's first page (the page reads 20), so T0 is read on its own.
  const newer = Array.from({ length: 20 }, (_, i) => ({ ticketId: `N${i}`, title: `Newer ${i}`, status: "completed", updatedAt: Date.now() - i * 1000 }));
  const paged = await startConsole({
    tickets: [...newer, { ticketId: "T0", title: "An older Ticket", status: "completed", startedAt: STARTED, updatedAt: STARTED + 30 * MINUTE, assignments: 1, outcome: { state: "ready", text: "Done long ago.", endedAt: STARTED + 30 * MINUTE } }],
    entries: { main: answers("main", [undefined]), T0: answers("zero", [0.1]) },
  });
  const { context, page } = await openConsole(browser, `${paged.url}#/ticket/T0`, DESKTOP);
  try {
    await page.waitForSelector(".ticket-summary .ticket-outcome >> text=Done long ago.");
    assert.equal(await label(page, "T0"), "이 Ticket의 Executor에게 (보내면 Ticket이 다시 열립니다)");
  } finally {
    await context.close();
    await paged.close();
  }
});

test("an ended Ticket whose transcript is taller than the window still opens on its summary", async () => {
  // Every line is its own row, so the conversation runs well past the window's height.
  const long = Array.from({ length: 60 }, (_, i) => ({ id: `long.${i}`, at: STARTED + i * MINUTE, kind: i % 2 === 0 ? "user" : "assistant", text: `line ${i}` }));
  const tall = await startConsole({
    tickets: [{ ticketId: "TL", title: "A long session", status: "completed", startedAt: STARTED, updatedAt: STARTED + 60 * MINUTE, assignments: 1, outcome: { state: "ready", text: "All of it is done.", endedAt: STARTED + 60 * MINUTE } }],
    entries: { main: answers("main", [undefined]), TL: long },
  });
  const { context, page } = await openConsole(browser, `${tall.url}#/ticket/TL`, DESKTOP);
  try {
    await page.waitForSelector(".ticket-summary .ticket-outcome");
    assert.ok(await inView(page, ".ticket-summary"), "the summary ends the transcript on screen");
    const followed = await page.locator('.conv[data-view="ticket:TL"] .conv-scroller').evaluate((node) => Math.abs(node.scrollHeight - node.scrollTop - node.clientHeight) < 2);
    assert.equal(followed, true, "the transcript follows the summary it gained");
  } finally {
    await context.close();
    await tall.close();
  }
});

test("a reader partway through a long summary keeps that place when leaving the Ticket and coming back", async () => {
  const report = Array.from({ length: 80 }, (_, i) => `Paragraph ${i} of the final report.`).join("\n\n");
  const long = await startConsole({
    tickets: [{ ticketId: "TR", title: "A long report", status: "completed", startedAt: STARTED, updatedAt: STARTED + 30 * MINUTE, assignments: 1, outcome: { state: "ready", text: report, endedAt: STARTED + 30 * MINUTE } }],
    entries: { main: answers("main", [undefined]), TR: answers("report", [0.1]) },
  });
  const { context, page } = await openConsole(browser, `${long.url}#/ticket/TR`, DESKTOP);
  const settleSummary = () => page.locator(".ticket-summary").evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
  });
  const summaryOffset = () =>
    page.evaluate(() => {
      const conv = document.querySelector('.conv[data-view="ticket:TR"]')!;
      const scroller = conv.querySelector(".conv-scroller")!;
      return document.querySelector(".ticket-summary")!.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    });
  try {
    await page.waitForSelector(".ticket-summary .ticket-outcome");
    // An entrance transform must not be mistaken for saved geometry or mask drift after restoring it.
    await settleSummary();
    // Read from inside the report, with its top above the screen and its rest below it.
    await page.evaluate(() => {
      const conv = document.querySelector('.conv[data-view="ticket:TR"]')!;
      const scroller = conv.querySelector(".conv-scroller")!;
      scroller.scrollTop += document.querySelector(".ticket-summary")!.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 200;
    });
    const before = await summaryOffset();
    assert.ok(before < -100, `the reading position is inside the summary (${before})`);
    await page.goto(`${long.url}#/main`);
    await page.waitForSelector('.conv[data-view="main"]');
    await page.goto(`${long.url}#/ticket/TR`);
    await page.waitForSelector(".ticket-summary .ticket-outcome");
    await settleSummary();
    const after = await summaryOffset();
    assert.ok(Math.abs(after - before) < 3, `the summary is where it was left (${before} → ${after})`);
  } finally {
    await context.close();
    await long.close();
  }
});

test("a Ticket in flight that ends brings its summary into view at the end of a long transcript", async () => {
  const long = Array.from({ length: 60 }, (_, i) => ({ id: `live.${i}`, at: STARTED + i * MINUTE, kind: i % 2 === 0 ? "user" : "assistant", text: `line ${i}` }));
  const live = await startConsole({
    tickets: [{ ticketId: "TX", title: "A long run", status: "working", startedAt: STARTED, updatedAt: STARTED + 60 * MINUTE, assignments: 1 }],
    entries: { main: answers("main", [undefined]), TX: long },
  });
  const { context, page } = await openConsole(browser, `${live.url}#/ticket/TX`, DESKTOP);
  try {
    await page.waitForSelector('.conv[data-view="ticket:TX"] .conv-scroller');
    const ended = STARTED + 61 * MINUTE;
    live.update("TX", { status: "completed", updatedAt: ended, assignments: 2, outcome: { state: "ready", text: "The long run is done.", endedAt: ended } });
    live.push("main", [{ id: "main.next", at: ended, kind: "assistant", text: "TX finished" }]);
    await page.waitForSelector(".ticket-summary .ticket-outcome");
    assert.ok(await inView(page, ".ticket-summary"), "the summary it gained ends the transcript on screen");
  } finally {
    await context.close();
    await live.close();
  }
});

// The owner asked for these shots at 1440 (light and dark) and 390 (PIVOT_REPORT_SCREENSHOT_DIR): an ended Ticket opens
// at the end of its transcript, where the summary now sits.
test("an ended Ticket's summary at the transcript's end: screenshots at 1440 light and dark and 390", async () => {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (dir === undefined) return;
  for (const [name, viewport, media] of [
    ["ticket-summary-light-1440", { width: 1440, height: 900 }, { colorScheme: "light" as const }],
    ["ticket-summary-dark-1440", { width: 1440, height: 900 }, { colorScheme: "dark" as const }],
    ["ticket-summary-light-390", PHONE, { colorScheme: "light" as const }],
  ] as const) {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T5`, viewport, media);
    try {
      await page.waitForSelector(".ticket-summary .ticket-outcome");
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.evaluate(() => {
        const drawn = Promise.withResolvers<undefined>();
        requestAnimationFrame(() => requestAnimationFrame(() => drawn.resolve(undefined)));
        return drawn.promise;
      });
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
    } finally {
      await context.close();
    }
  }
});
