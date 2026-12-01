// The desktop shell (#159): Main docked in its own sidebar beside a body of Ticket tabs, the panel of Jobs, Models and
// Extensions under the body, and the frame's landmarks. Checked at 1440 and 1280 wide in Chrome.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser, openConsole, startConsole, type ConsoleServer, type FakeEntry, type Viewport } from "./page.ts";

function turns(prefix: string, count: number): FakeEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}.${i + 1}`,
    at: 1_000_000 + i * 1000,
    kind: i % 2 === 0 ? "user" : "assistant",
    text: `${prefix} entry ${i + 1}: ${"a sentence long enough to wrap onto a second line in a sidebar. ".repeat(2)}`,
  }));
}

const WIDE: Viewport = { width: 1440, height: 900 };
const LAPTOP: Viewport = { width: 1280, height: 800 };
const MAIN_CONV = '.conv[data-view="main"]';
const MAIN_INPUT = '.composer[data-view="main"] .composer-input';

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: Date.now() },
      { ticketId: "T3", title: "Write the notes", status: "working", updatedAt: Date.now() },
      { ticketId: "T2", title: "An earlier report", status: "completed", updatedAt: Date.now() - 86_400_000 },
    ],
    entries: { main: turns("main", 30), T1: turns("ticket", 6), T3: turns("notes", 4) },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// The body's tab strip; the bottom panel has a tablist of its own.
const BODY_TAB = '.body-tabs [role="tab"]';
const tabNames = (page: Page) => page.locator(BODY_TAB).allTextContents();
const selectedTab = (page: Page) => page.locator(`${BODY_TAB}[aria-selected="true"]`).textContent();

/** The key of the first row of Main's transcript whose bottom is below its top edge: the line being read. */
const mainReadingRow = (page: Page) =>
  page.evaluate((conv) => {
    const scroller = document.querySelector(`${conv} .conv-scroller`)!;
    const top = scroller.getBoundingClientRect().top;
    return [...document.querySelectorAll(`${conv} .conv-rows > [data-row-key]`)].find((node) => node.getBoundingClientRect().bottom > top + 1)?.getAttribute("data-row-key");
  }, MAIN_CONV);

for (const viewport of [WIDE, LAPTOP]) {
  test(`${viewport.width} wide: Main stays in sight beside an open Ticket tab, and nothing opens a second copy of it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      assert.ok(await page.isVisible('aside[aria-label="Main"]'));
      assert.deepEqual(await tabNames(page), ["Fix the build"]);
      // The list's Main item opens Main where it lives: no tab, and still one transcript of it.
      await page.click('.sidebar .nav-item:has-text("Main")');
      assert.equal(new URL(page.url()).hash, "#/main");
      assert.deepEqual(await tabNames(page), ["Fix the build"]);
      assert.equal(await page.locator(`${BODY_TAB}[aria-selected="true"]`).count(), 0);
      assert.ok(await page.isVisible(".body-empty"));
      // All shows the Tickets, never Main's entries, and has no composer of its own to reach Main through.
      await page.click('.sidebar .nav-item:has-text("전체")');
      await page.waitForSelector('.conv[data-view="all"] >> text=notes entry 4');
      assert.equal(await page.locator('.conv[data-view="all"] >> text=main entry').count(), 0);
      assert.equal(await page.isVisible('.composer[data-view="all"]'), false);
      assert.equal(await page.locator(MAIN_CONV).count(), 1, "one copy of Main's conversation, in its sidebar");
      assert.equal(await page.locator('.composer[data-view="main"]').count(), 1);
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: hiding and showing Main keeps its draft and its reading position`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      await page.fill(MAIN_INPUT, "a note for Main");
      await page.evaluate((conv) => {
        const scroller = document.querySelector(`${conv} .conv-scroller`)!;
        const row = document.querySelector(`${conv} .conv-rows > [data-row-key="main.21"]`)!;
        scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      }, MAIN_CONV);
      assert.equal(await mainReadingRow(page), "main.21");
      await page.keyboard.press("Alt+KeyM");
      assert.equal(await page.isVisible('aside[aria-label="Main"]'), false, "Alt+M hides Main");
      assert.equal(await page.getAttribute(".toggle-main", "aria-pressed"), "false");
      await page.click(".toggle-main");
      assert.ok(await page.isVisible('aside[aria-label="Main"]'), "the title bar's toggle shows it again");
      assert.equal(await page.inputValue(MAIN_INPUT), "a note for Main");
      assert.equal(await mainReadingRow(page), "main.21");
      await page.click(".mainbar-hide");
      await page.keyboard.press("Alt+KeyM");
      assert.ok(await page.isVisible('aside[aria-label="Main"]'));
      assert.equal(await page.inputValue(MAIN_INPUT), "a note for Main");
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: the Jobs, Models and Extensions tabs work from the bottom panel`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      assert.equal(await page.isVisible('section[aria-label="패널"]'), false);
      await page.click(".toggle-panel");
      assert.ok(await page.isVisible('section[aria-label="패널"]'));
      for (const [name, id] of [["모델", "models"], ["Extension", "extensions"], ["작업", "jobs"]]) {
        await page.click(`.bottom-panel [role="tab"]:has-text("${name}")`);
        assert.equal(await page.getAttribute(`.bottom-panel [role="tab"]:has-text("${name}")`, "aria-selected"), "true");
        // Read the section's own state: the fake core serves no models, so a shown section may still be empty.
        const shown = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".bottom-panel [role=tabpanel]")].filter((node) => !node.hidden).map((node) => node.id));
        assert.deepEqual(shown, [`panel-${id}`], `${name} shows its section and only it`);
      }
      await page.keyboard.press("Control+Period");
      assert.equal(await page.isVisible('section[aria-label="패널"]'), false, "the panel's key closes it");
    } finally {
      await context.close();
    }
  });
}

// ---- Main enlarged over the body (#161) ----------------------------------------------------------------------------

const mainWidth = (page: Page) => page.locator("aside.mainbar").evaluate((node) => node.getBoundingClientRect().width);

for (const viewport of [WIDE, LAPTOP]) {
  test(`${viewport.width} wide: enlarging and shrinking Main keeps its draft, its reading position and the tabs under it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      await page.click('.sidebar .nav-item:has-text("Write the notes")');
      await page.click('.sidebar .nav-item:has-text("Fix the build")');
      await page.fill(MAIN_INPUT, "a note for Main");
      await page.evaluate((conv) => {
        const scroller = document.querySelector(`${conv} .conv-scroller`)!;
        const row = document.querySelector(`${conv} .conv-rows > [data-row-key="main.21"]`)!;
        scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      }, MAIN_CONV);
      const narrow = await mainWidth(page);
      const kept = async () => ({ draft: await page.inputValue(MAIN_INPUT), row: await mainReadingRow(page), tabs: await tabNames(page), open: await selectedTab(page) });
      const before = await kept();
      assert.deepEqual(before, { draft: "a note for Main", row: "main.21", tabs: ["Fix the build", "Write the notes"], open: "Fix the build" });

      await page.click(".mainbar-wide");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      assert.ok((await mainWidth(page)) > narrow * 2, "Main covers the body");
      assert.equal(await page.isVisible("main.body"), false, "the body is under it");
      assert.deepEqual(await kept(), before, "enlarged: the same draft, line, tabs and open tab");

      await page.click(".mainbar-wide");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false");
      assert.equal(await mainWidth(page), narrow);
      assert.deepEqual(await kept(), before, "shrunk: the same again");
      assert.ok(await page.isVisible('.conv[data-view="ticket:T1"] >> text=ticket entry 6'), "the open tab shows as it was");
    } finally {
      await context.close();
    }
  });
}

test("the panel opens over an enlarged Main from the title bar and from Ctrl+Period, shrinking Main so it can be used", async () => {
  const { context, page } = await openConsole(browser, server.url, WIDE);
  const panel = 'section[aria-label="패널"]';
  const usable = () => page.locator(panel).evaluate((node) => node.checkVisibility() && node.closest("[inert]") === null);
  try {
    await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
    for (const open of [() => page.click(".toggle-panel"), () => page.keyboard.press("Control+Period")]) {
      // The fresh open starts enlarged; the second round enlarges Main again.
      if ((await page.getAttribute(".mainbar-wide", "aria-pressed")) !== "true") await page.click(".mainbar-wide");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      await open();
      await page.waitForSelector(panel, { state: "visible" });
      assert.equal(await usable(), true, "the panel is in sight and reachable");
      assert.equal(await page.getAttribute(".toggle-panel", "aria-expanded"), "true");
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false", "Main went back to its sidebar");
      await page.click(`.bottom-panel [role="tab"]:has-text("모델")`);
      assert.equal(await page.getAttribute(`.bottom-panel [role="tab"]:has-text("모델")`, "aria-selected"), "true");
    }
    // Enlarging Main again closes the panel rather than leaving it open under Main.
    await page.click(".mainbar-wide");
    assert.equal(await page.getAttribute(".toggle-panel", "aria-expanded"), "false");
  } finally {
    await context.close();
  }
});

test("over an enlarged Main the skip link lands in Main, both on a fresh open and after the button enlarged it", async () => {
  // Focus is in sight and reachable: not under the hidden, inert body.
  const landed = (page: Page) =>
    page.evaluate(() => {
      const focused = document.activeElement as HTMLElement | null;
      return { inMain: focused?.closest(".mainbar") !== null, usable: focused?.checkVisibility() === true && focused.closest("[inert]") === null };
    });
  for (const [address, enlarge] of [
    ["", async () => undefined],
    ["#/ticket/T1", (page: Page) => page.click(".mainbar-wide")],
  ] as const) {
    const { context, page } = await openConsole(browser, `${server.url}${address}`, WIDE);
    try {
      await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
      await enlarge(page);
      assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
      await page.focus(".skip-link");
      await page.keyboard.press("Enter");
      assert.deepEqual(await landed(page), { inMain: true, usable: true }, `opened at "${address}"`);
    } finally {
      await context.close();
    }
  }
});

test("a fresh open with no view in the address shows Main enlarged; opening a Ticket from it shrinks Main so the tab shows", async () => {
  const { context, page } = await openConsole(browser, server.url, WIDE);
  try {
    await page.waitForSelector(`${MAIN_CONV} >> text=main entry 30`);
    assert.equal(new URL(page.url()).hash, "#/main");
    assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "true");
    assert.equal(await page.isVisible("main.body"), false);
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false");
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    // A reload names the Ticket in the address, so it opens the Ticket beside a narrow Main.
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    assert.equal(await page.getAttribute(".mainbar-wide", "aria-pressed"), "false");
  } finally {
    await context.close();
  }
});

test("a Ticket opens as a tab, opening it again focuses that tab, and a reload restores the tabs and the open one", async () => {
  const { context, page } = await openConsole(browser, server.url, LAPTOP);
  try {
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    await page.click('.sidebar .nav-item:has-text("Write the notes")');
    await page.click('.sidebar .nav-item:has-text("Fix the build")');
    assert.deepEqual(await tabNames(page), ["Fix the build", "Write the notes"]);
    assert.equal(await selectedTab(page), "Fix the build");
    await page.reload();
    await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
    assert.deepEqual(await tabNames(page), ["Fix the build", "Write the notes"]);
    assert.equal(await selectedTab(page), "Fix the build");
    assert.equal(new URL(page.url()).hash, "#/ticket/T1");
  } finally {
    await context.close();
  }
});

test("the tab strip answers the arrow keys and Delete, and each close button is named after its tab", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    await page.click('.sidebar .nav-item:has-text("Write the notes")');
    await page.click('.sidebar .nav-item:has-text("전체")');
    assert.deepEqual(await tabNames(page), ["Fix the build", "Write the notes", "전체"]);
    assert.deepEqual(await page.locator(".tab-close").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))), ["Fix the build 닫기", "Write the notes 닫기", "전체 닫기"]);
    await page.focus(`${BODY_TAB}:has-text("전체")`);
    await page.keyboard.press("ArrowRight");
    assert.equal(await selectedTab(page), "Fix the build", "the arrows wrap");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Fix the build");
    await page.keyboard.press("ArrowRight");
    assert.equal(await selectedTab(page), "Write the notes");
    await page.keyboard.press("Delete");
    assert.deepEqual(await tabNames(page), ["Fix the build", "전체"]);
    assert.equal(await selectedTab(page), "전체", "closing the open tab opens its neighbour");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "전체", "and focus lands on it");
    await page.click('[aria-label="Fix the build 닫기"]');
    assert.deepEqual(await tabNames(page), ["전체"]);
    assert.equal(await selectedTab(page), "전체", "closing another tab keeps the open one");
    await page.click('[aria-label="전체 닫기"]');
    assert.deepEqual(await tabNames(page), []);
    assert.equal(new URL(page.url()).hash, "#/main", "with no tab left, Main is what is open");
  } finally {
    await context.close();
  }
});

test("the frame names its landmarks and has one h1", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, WIDE);
  try {
    assert.equal(await page.locator("h1").count(), 1);
    const landmarks = await page.evaluate(() =>
      [...document.querySelectorAll("header.titlebar, nav.activitybar, aside.sidebar, main, aside.mainbar, footer.statusbar")].map((node) => `${node.tagName.toLowerCase()}:${node.getAttribute("aria-label")}`),
    );
    assert.deepEqual(landmarks, ["header:제목 표시줄", "nav:활동 표시줄", "aside:기본 사이드바", "main:본문", "aside:Main", "footer:상태 표시줄"]);
    // The sidebar and Main swap sides together, and the choice survives a reload.
    const leftOf = (selector: string) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().left);
    assert.ok((await leftOf("aside.sidebar")) < (await leftOf("aside.mainbar")));
    await page.click(".toggle-side");
    assert.ok((await leftOf("aside.sidebar")) > (await leftOf("aside.mainbar")));
    await page.reload();
    await page.waitForSelector("aside.mainbar");
    assert.ok((await leftOf("aside.sidebar")) > (await leftOf("aside.mainbar")));
  } finally {
    await context.close();
  }
});

test("Shift+Tab changes the thinking level of the conversation in focus: Main's beside a Ticket tab, the Ticket's in its own composer", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    // Every conversation runs a model with two levels; each change is recorded by the route it goes to.
    const changes: string[] = [];
    const settings = { model: { provider: "test", model: "two-levels" }, thinkingLevel: "off" };
    await page.route("**/api/agents?*", (route) =>
      route.fulfill({ json: { settings, catalogue: { items: [{ provider: "test", model: "two-levels", contextWindow: 1, thinkingLevels: ["off", "low"], cost: { input: 0, output: 0 } }] } } }),
    );
    for (const path of ["models", "agent"]) {
      await page.route(`**/api/${path}`, (route) => {
        // Main's level-only change reads the model the settings file holds before it writes.
        if (route.request().method() !== "POST") return path === "models" ? route.fulfill({ json: { roles: [{ role: "main", ...settings }] } }) : route.fallback();
        changes.push(`${path} ${JSON.parse(route.request().postData() ?? "{}").thinkingLevel}`);
        return route.fulfill({ json: path === "agent" ? { ...settings, thinkingLevel: "low" } : {} });
      });
    }
    await page.reload();
    // "끔" is the "off" level's label.
    await page.waitForSelector('.composer[data-view="ticket:T1"] .thinking-toggle:has-text("끔")');
    await page.waitForSelector('.composer[data-view="main"] .thinking-toggle:has-text("끔")');

    const posted = (path: string) => page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === path);
    await page.focus(MAIN_INPUT);
    let sent = posted("/api/models");
    await page.keyboard.press("Shift+Tab");
    await sent;
    await page.focus('.composer[data-view="ticket:T1"] .composer-input');
    sent = posted("/api/agent");
    await page.keyboard.press("Shift+Tab");
    await sent;
    assert.deepEqual(changes, ["models low", "agent low"], "Main's change goes to Main's settings, the Ticket's to the Ticket's");
  } finally {
    await context.close();
  }
});

test("a model saved in the Models view reaches Main's composer, and a level change there keeps it", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    // The settings file the host reads and writes, and a catalogue of two models with the same two levels.
    const item = (model: string) => ({ provider: "test", model, contextWindow: 1, thinkingLevels: ["off", "low"], cost: { input: 0, output: 0 } });
    let file = { model: { provider: "test", model: "a" }, thinkingLevel: "off" };
    const writes: unknown[] = [];
    await page.route("**/api/agents?*", (route) => route.fulfill({ json: { settings: file, catalogue: { items: [item("a"), item("b")] } } }));
    await page.route("**/api/models", (route) => {
      const row = () => ({ role: "main", ...file, source: "settings", path: "settings.json", inEffect: true });
      if (route.request().method() !== "POST") return route.fulfill({ json: { roles: [row()] } });
      const body = JSON.parse(route.request().postData() ?? "{}");
      writes.push(body);
      file = { model: body.model, thinkingLevel: body.thinkingLevel ?? file.thinkingLevel };
      return route.fulfill({ json: { row: row(), applied: "live" } });
    });
    await page.reload();
    await page.waitForSelector('.composer[data-view="main"] .model-toggle:has-text("(test) a")');

    await page.click(".toggle-panel");
    await page.click('.bottom-panel [role="tab"]:has-text("모델")');
    await page.selectOption('select[aria-label="Main 모델"]', "test/b");
    await page.waitForSelector('.composer[data-view="main"] .model-toggle:has-text("(test) b")');

    await page.focus(MAIN_INPUT);
    const sent = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/models");
    await page.keyboard.press("Shift+Tab");
    await sent;
    assert.deepEqual(writes.at(-1), { role: "main", model: { provider: "test", model: "b" }, thinkingLevel: "low" }, "the level changes and the saved model stays");
  } finally {
    await context.close();
  }
});

for (const width of [721, 768, 800]) {
  test(`${width} wide: the body keeps room to read and write in, and the Ticket list lies over it only while opened`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, { width, height: 800 });
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] >> text=ticket entry 6');
      assert.equal(await page.getAttribute("#app", "data-shell"), "desktop");
      const widthOf = (selector: string) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().width);
      const room = async () => ({ body: await widthOf("main.body"), input: await widthOf('.composer[data-view="ticket:T1"] .composer-input') });
      const first = await room();
      assert.ok(first.body >= 400, `the body is ${first.body} px wide`);
      assert.ok(first.input >= 320, `the Ticket's input is ${first.input} px wide`);
      assert.ok(await page.isVisible(MAIN_INPUT), "Main stays beside it");
      assert.equal(await page.isVisible(".sidebar"), false, "the list starts closed");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing scrolls sideways");

      await page.click(".toggle-sidebar");
      assert.ok(await page.isVisible(".sidebar"));
      assert.deepEqual(await room(), first, "the open list lies over the body without narrowing it");
      await page.click('.sidebar .nav-item:has-text("Write the notes")');
      await page.waitForSelector('.conv[data-view="ticket:T3"] >> text=notes entry 4');
      assert.equal(await page.isVisible(".sidebar"), false, "picking a Ticket closes the list");
    } finally {
      await context.close();
    }
  });
}

test("a window narrowed and widened again keeps the wide sidebar choice the narrow one never stored", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, LAPTOP);
  try {
    assert.ok(await page.isVisible(".sidebar"), "wide, the list sits beside the body");
    await page.setViewportSize({ width: 800, height: 800 });
    await page.waitForSelector(".sidebar", { state: "hidden" });
    await page.click(".toggle-sidebar");
    await page.click(".toggle-sidebar");
    await page.setViewportSize(LAPTOP);
    await page.waitForSelector(".sidebar", { state: "visible" });
  } finally {
    await context.close();
  }
});
