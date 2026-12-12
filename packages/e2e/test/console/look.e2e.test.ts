// The console's look and keyboard rules (#160), measured in Chrome at 1440, 1280, 390 and 320 wide, in light and in dark:
// contrast, the type scale, the spacing grid, target sizes, no sideways overflow, one h1, one status line and no other
// live region, no uppercase transforms or background images, the skip link first, a 2 px ring on every stop, and no
// running animation under reduced motion. A failure names every element that broke a rule.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP_RULES, focusRing, measureLook, PHONE_RULES, type LookReport, type LookRules } from "./look.ts";
import { launchBrowser, MAIN_IN_RIGHT, moveTabToArea, openConsole, startConsole, type ConsoleServer, type FakeEntry, type Viewport } from "./page.ts";

const T0 = Date.now() - 3_600_000;
const at = (minute: number) => T0 + minute * 60_000;

// One of every kind of row the page draws: a person's message, an answer in markdown (with its turn's usage, so the
// usage line under the composer is measured too), a thought, tool steps (one failed), and a report.
const ticketEntries: FakeEntry[] = [
  { id: "t.1", at: at(0), kind: "trigger", text: "빌드를 고쳐 줘" },
  { id: "t.2", at: at(1), kind: "thinking", text: "The build fails in the linker step; read the log first." },
  { id: "t.3", at: at(2), kind: "tool_call", tool: "bash", args: JSON.stringify({ command: "pnpm run build" }), callId: "c1" },
  { id: "t.4", at: at(3), kind: "tool_result", tool: "bash", callId: "c1", text: "error: cannot find module 'left-pad'\n".repeat(3), isError: true },
  { id: "t.5", at: at(4), kind: "tool_call", tool: "read", args: JSON.stringify({ path: "package.json" }), callId: "c2" },
  { id: "t.6", at: at(5), kind: "tool_result", tool: "read", callId: "c2", text: '{ "name": "demo" }' },
  {
    id: "t.7",
    at: at(6),
    kind: "assistant",
    text: "## Cause\n\nThe lockfile names a package the registry removed. Run `npm ci` after the fix:\n\n- pin the version\n- rebuild\n\n```sh\nnpm ci\n```\n\nSee [the log](https://example.invalid/log).",
    model: "test/model",
    thinkingLevel: "medium",
    usage: { input: 12_400, output: 820, cacheRead: 9_600, cacheWrite: 0, totalTokens: 22_820, cost: 0.0312 },
  },
  { id: "t.8", at: at(7), kind: "report", text: "Ready\n\nThe build passes again; the lockfile pins 1.3.0." },
  // A tool still running: the one motion that holds while nothing changes, a spinner.
  { id: "t.9", at: at(8), kind: "tool_call", tool: "bash", args: JSON.stringify({ command: "pnpm test" }), callId: "c3" },
];

const mainEntries: FakeEntry[] = Array.from({ length: 8 }, (_, i) => ({
  id: `m.${i + 1}`,
  at: at(10 + i),
  kind: i % 2 === 0 ? "user" : "assistant",
  text: i % 2 === 0 ? `질문 ${i + 1}: 지금 무엇이 돌고 있나요?` : `T1 is working on the build; ${i + 1} steps so far.`,
}));
// A code line wider than any column, which scrolls inside its block rather than widening the transcript.
mainEntries.push({ id: "m.9", at: at(18), kind: "assistant", text: `\`\`\`sh\necho ${"long ".repeat(80)}\n\`\`\`` });

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [
      { ticketId: "T1", title: "Fix the build", status: "working", updatedAt: at(7) },
      { ticketId: "T3", title: "Write the release notes", status: "blocked", updatedAt: at(2), questions: [{ id: "q1", text: "Which release?", blocking: true, askedAt: at(2) }] },
      { ticketId: "T2", title: "An earlier report", status: "completed", updatedAt: T0 - 86_400_000 },
    ],
    entries: { main: [...mainEntries,
      { id: "r1", at: at(19), kind: "report", text: "Report: Build ready", report: { ticketId: "T1", seq: 1, receivedAt: at(19), state: "ready", text: "The build passes.\n\n- Lockfile pinned\n- Tests passed" } },
      { id: "r2", at: at(20), kind: "report", text: "Report: Which release?", report: { ticketId: "T3", seq: 2, receivedAt: at(20), state: "blocked", text: "Choose the release for the notes.", interview: { messages: [
        { version: "1.0", createSurface: { surfaceId: "interview:T3:2", catalogId: "https://example.org/pivot/catalogs/interview/v1" } },
        { version: "1.0", updateComponents: { surfaceId: "interview:T3:2", components: [
          { id: "root", component: "Interview", children: ["q1"] },
          { id: "q1", component: "Question", questionId: "q1", kind: "choice", text: "Which release?", options: [{ key: "stable", label: "Stable release", result: "Publish stable notes", recommended: true }, { key: "next", label: "Next release", result: "Keep as draft" }], state: "open", required: true },
        ] } },
        { version: "1.0", updateDataModel: { surfaceId: "interview:T3:2", path: "/", value: {} } },
      ] } } },
    ], T1: ticketEntries },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const SIZES: readonly [Viewport, LookRules][] = [
  [{ width: 1440, height: 900 }, DESKTOP_RULES],
  [{ width: 1280, height: 800 }, DESKTOP_RULES],
  [{ width: 390, height: 844 }, PHONE_RULES],
  [{ width: 320, height: 640 }, PHONE_RULES],
];

/** Every broken rule in one state of the page, as lines; empty when the state follows them all. */
function broken(state: string, report: LookReport): string[] {
  const lines = (rule: string, items: readonly string[]) => items.map((item) => `${state}: ${rule}: ${item}`);
  return [
    ...lines("contrast", report.contrast),
    ...lines("type scale", report.type),
    ...lines("spacing grid", report.spacing),
    ...lines("target size", report.targets),
    ...lines("sideways overflow", report.overflow),
    ...lines("live region besides the status line", report.liveRegions),
    ...lines("uppercase transform", report.uppercase),
    ...lines("background image", report.backgrounds),
    ...lines("control without a name", report.unnamed),
    ...(report.h1 === 1 ? [] : [`${state}: ${report.h1} h1 elements`]),
    ...(report.statusLines === 1 ? [] : [`${state}: ${report.statusLines} status lines`]),
  ];
}

/** `least`: the fewest text runs and targets the state draws, so a blank or half-drawn page fails rather than passes. */
async function measure(page: Page, rules: LookRules, state: string, least = { text: 10, targets: 3 }): Promise<string[]> {
  // A row fading in is measured once it has arrived, not half transparent: wait for every animation that ends. One that
  // is cancelled (its row stopped being the last, or was replaced) is over too, not a failure.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const report = await page.evaluate(measureLook, rules);
  assert.ok(report.checked.text > least.text && report.checked.targets > least.targets, `${state}: the page drew something to measure: ${JSON.stringify(report.checked)}`);
  return broken(state, report);
}

for (const [viewport, rules] of SIZES) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${viewport.width} wide, ${colorScheme}: every rule holds in Ticket, Inbox, Tickets, Report, question, Main drawer and settings`, async () => {
      const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, { colorScheme, storage: MAIN_IN_RIGHT });
      try {
        await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-rows >> text=1.3.0');
        const phone = viewport.width <= 720;
        const found = await measure(page, rules, "a Ticket open");
        if (phone) await page.click(".drawer-left-toggle");
        found.push(...(await measure(page, rules, "Inbox sidebar")));
        await page.click(".left-tickets");
        found.push(...(await measure(page, rules, "Tickets sidebar")));
        if (phone) await page.click('.nav-item:has-text("Fix the build")');
        for (const [ticket, seq, state] of [["T1", 1, "Report document"], ["T3", 2, "question document"]] as const) {
          await page.goto(`${server.url}#/report/${ticket}/${seq}`);
          await page.waitForSelector(".report-page .report-body");
          if (ticket === "T3") {
            await page.waitForSelector(".interview-question");
            await page.check('[data-interview-option="stable"] input');
          }
          found.push(...(await measure(page, rules, state)));
        }
        if (phone) {
          await page.click(".drawer-right-toggle");
          found.push(...(await measure(page, rules, "right drawer")));
          await page.keyboard.press("Escape");
        }
        await page.keyboard.press("Control+Comma");
        await page.waitForSelector(".settings-page");
        await page.waitForSelector(".settings-page .ext-lead", { timeout: 5_000 });
        // The full-page settings cover the frame, which is inert under it: what is measured is the page itself (way
        // back, heading, both sections' controls).
        found.push(...(await measure(page, { ...rules, root: ".settings-page" }, "settings open", { text: 3, targets: 0 })));
        assert.deepEqual(found, []);
      } finally {
        await context.close();
      }
    });
  }

  test(`${viewport.width} wide: the skip link is the first stop, and every stop after it shows a 2 px ring that nothing clips`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-rows >> text=1.3.0');
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("skip-link")), true, "the first Tab lands on the skip link");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), "본문으로 건너뛰기");
      const missing: string[] = [];
      const ring = await page.evaluate(focusRing);
      if (ring) missing.push(ring);
      // Walk the stops until focus leaves the page for the browser's own controls, or 40 stops.
      let stops = 1;
      for (; stops < 40; stops += 1) {
        await page.keyboard.press("Tab");
        const problem = await page.evaluate(focusRing);
        if (problem === "nothing focused") break;
        if (problem) missing.push(problem);
      }
      assert.ok(stops >= 5, `only ${stops} stops`);
      assert.deepEqual(missing, []);
    } finally {
      await context.close();
    }
  });

  test(`${viewport.width} wide: the skip link moves focus to the body`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => document.activeElement?.closest("main, .phone-item") !== null), true);
    } finally {
      await context.close();
    }
  });
}

/** The left and right edges of the visible transcript column and composer frame of one view, in CSS pixels. */
async function columnEdges(page: Page, view: string) {
  return page.evaluate((key) => {
    const edges = (selector: string) => {
      const node = [...document.querySelectorAll<HTMLElement>(selector)].find((item) => item.offsetParent !== null);
      const box = node?.getBoundingClientRect();
      return box ? { left: box.left, right: box.right } : undefined;
    };
    const scroller = [...document.querySelectorAll<HTMLElement>(`.conv[data-view="${key}"] .conv-scroller`)].find((item) => item.offsetParent !== null);
    return {
      transcript: edges(`.conv[data-view="${key}"] .conv-rows`),
      composer: edges(`.composer[data-view="${key}"] .composer-frame`),
      sideways: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
      gutter: scroller ? scroller.offsetWidth - scroller.clientWidth : 0,
    };
  }, view);
}

for (const [viewport] of SIZES.slice(0, 3)) {
  test(`${viewport.width} wide: the transcript and composer fit their reading column, in Main and in a Ticket, with or without scrollbars`, async () => {
    const found: string[] = [];
    const compare = async (page: Page, view: string, state: string) => {
      const { transcript, composer, sideways, gutter } = await columnEdges(page, view);
      assert.ok(transcript && composer, `${state}: both drawn`);
      if (transcript.left > composer.left + 0.5 || transcript.right < composer.right - 0.5) {
        found.push(`${state}: transcript ${transcript.left}..${transcript.right}, composer ${composer.left}..${composer.right}`);
      }
      if (sideways > 0) found.push(`${state}: the transcript scrolls ${sideways} px sideways`);
      if (state.startsWith("scrollbars") && gutter === 0) found.push(`${state}: no scrollbar took width, so nothing was measured with one`);
    };
    const scrollbars = await launchBrowser({ classicScrollbars: true });
    try {
      for (const [shown, colorScheme] of [[browser, "light"], [browser, "dark"], [scrollbars, "light"], [scrollbars, "dark"]] as const) {
        const state = `${shown === scrollbars ? "scrollbars " : ""}${colorScheme}`;
        for (const [hash, view] of [["#/main", "main"], ["#/ticket/T1", "ticket:T1"]] as const) {
          // Short enough that every transcript overflows, so the drawn scrollbar takes width.
          const size = shown === scrollbars ? { width: viewport.width, height: 400 } : viewport;
          // Main sits in the right area, where this measurement compares it with the centre: the two columns' composers
          // must line up on their own edges.
          const { context, page } = await openConsole(shown, `${server.url}${hash}`, size, { colorScheme, storage: MAIN_IN_RIGHT });
          try {
            // On a phone Main is in the right area, which the drawer has to open; on the desktop it is beside the centre.
            if (view === "main" && viewport.width <= 720) await page.click(".drawer-right-toggle");
            await page.locator(`.conv[data-view="${view}"] .conv-rows .row`).last().waitFor();
            await compare(page, view, `${state} ${view}`);
            // The same reading in the centre: Main moved there keeps the column's edges.
            if (view === "main") {
              await moveTabToArea(page, "main", "center");
              await page.locator(`main.body .conv[data-view="main"] .conv-rows .row`).last().waitFor();
              await compare(page, view, `${state} Main in the centre`);
            }
          } finally {
            await context.close();
          }
        }
      }
    } finally {
      await scrollbars.close();
    }
    assert.deepEqual(found, []);
  });
}

test("1280 wide: the Ticket's send ends its bottom row 20 px from the pane edge, as Main's does", async () => {
  for (const colorScheme of ["light", "dark"] as const) {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, SIZES[1]![0], { colorScheme, storage: MAIN_IN_RIGHT });
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-rows .row');
      const placed = await page.evaluate(() => {
        const one = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.offsetParent !== null);
        const of = (view: string) => {
          const send = one(`.composer[data-view="${view}"] .composer-send`);
          const foot = one(`.composer[data-view="${view}"] .composer-foot`);
          const frame = one(`.composer[data-view="${view}"] .composer-frame`);
          const pane = one(`.composer[data-view="${view}"]`)?.closest("main.body, aside.mainbar");
          if (!send || !foot || !frame || !pane) return undefined;
          const box = send.getBoundingClientRect();
          return {
            inset: Math.round((pane.getBoundingClientRect().right - box.right) * 100) / 100,
            size: `${box.width}x${box.height}`,
            radius: getComputedStyle(frame).borderTopLeftRadius,
            past: [...foot.children].filter((child) => child.getBoundingClientRect().right > box.right + 0.5).length,
          };
        };
        return { main: of("main"), ticket: of("ticket:T1") };
      });
      assert.ok(placed.main && placed.ticket, `${colorScheme}: both composers are drawn`);
      for (const [view, box] of Object.entries(placed)) {
        assert.ok(box, `${colorScheme} ${view}: measured`);
        assert.equal(box.size, "28x28", `${colorScheme} ${view}: the send is the decided 28 px`);
        assert.equal(box.inset, 20, `${colorScheme} ${view}: the send is 20 px from the pane edge`);
        assert.equal(box.radius, "12px", `${colorScheme} ${view}: the composer is one 12 px shell`);
        assert.equal(box.past, 0, `${colorScheme} ${view}: nothing in the bottom row reaches past the send`);
      }
    } finally {
      await context.close();
    }
  }
});

for (const [viewport] of [SIZES[1]!, SIZES[2]!]) {
  test(`${viewport.width} wide: Escape closes settings or a picker from any focus, and focus returns to what opened it`, async () => {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
    try {
      const input = '.composer[data-view="ticket:T1"] .composer-input';
      const focusedIs = (selector: string) => page.evaluate((s) => document.activeElement === document.querySelector(s), selector);
      await page.focus(input);
      await page.keyboard.press("Control+Comma");
      await page.waitForSelector(".settings-page");
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".settings-page").count(), 0, "settings closed from any focus");
      assert.equal(await focusedIs(input), true, "focus is back in the composer that opened it");

      const toggle = '.composer[data-view="ticket:T1"] .model-toggle';
      await page.click(toggle);
      assert.equal(await page.getAttribute(toggle, "aria-expanded"), "true");
      const popover = await page.getAttribute(toggle, "aria-controls");
      assert.ok(popover && (await page.isVisible(`#${popover}`)), "the toggle names the picker it opens");
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await page.keyboard.press("Escape");
      assert.equal(await page.getAttribute(toggle, "aria-expanded"), "false");
      assert.equal(await focusedIs(toggle), true, "focus is back on the toggle");
    } finally {
      await context.close();
    }
  });
}

test("with reduced motion, nothing animates: drawn, a run opened, settings opened; without it, a running tool spins", async () => {
  for (const [viewport] of SIZES) {
    const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, viewport, { reducedMotion: "reduce" });
    try {
      await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-rows >> text=1.3.0');
      const running: string[] = [];
      const look = async (state: string) => running.push(...(await page.evaluate(measureLook, DESKTOP_RULES)).animations.map((name) => `${viewport.width} ${state}: ${name}`));
      await look("drawn");
      await page.click('.conv[data-view="ticket:T1"] .steps-head >> nth=0');
      await look("a run opened");
      await page.keyboard.press("Control+Comma");
      await page.waitForSelector(".settings-page");
      await look("settings opened");
      assert.deepEqual(running, []);
    } finally {
      await context.close();
    }
  }
  // The same page with motion allowed: the probe sees the spinner, so an empty list above is not a blind probe.
  const { context, page } = await openConsole(browser, `${server.url}#/ticket/T1`, SIZES[0]![0], { reducedMotion: "no-preference" });
  try {
    await page.waitForSelector('.conv[data-view="ticket:T1"] .conv-rows >> text=1.3.0');
    await page.click('.conv[data-view="ticket:T1"] .steps-head >> nth=-1');
    await page.waitForSelector('.conv[data-view="ticket:T1"] .status-running');
    const animations = (await page.evaluate(measureLook, DESKTOP_RULES)).animations;
    assert.ok(animations.some((name) => name.includes("status-running")), animations.join("; "));
  } finally {
    await context.close();
  }
});
