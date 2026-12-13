// The update chip in the header (#update): what it says in each state, what its popover lists, that it is absent where
// the check is off, and that the page with it open still follows the look rules at both widths in light and dark.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { UpdateState } from "@pivot/host";
import type { Browser, Page } from "playwright-core";
import { DESKTOP_RULES, measureLook, PHONE_RULES, type LookReport } from "./look.ts";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type ConsoleServer } from "./page.ts";

const NOW = Date.now();
const MINUTE = 60_000;

const state = (over: Partial<UpdateState> = {}): UpdateState => ({
  kind: "checkout",
  channel: "dev",
  branch: "dev",
  behind: 0,
  ahead: 0,
  commits: [],
  notes: [],
  needs: [],
  installOwed: false,
  buildOwed: false,
  versions: {
    installed: { version: "0.4.3", commit: "a".repeat(40) },
    newest: { version: "0.4.4", commit: "b".repeat(40) },
    running: { version: "0.4.3", commit: "a".repeat(40), startedAt: NOW - 30 * MINUTE },
  },
  restartNeeded: false,
  fetchedAt: NOW - 20 * MINUTE,
  checkedAt: NOW - 3 * MINUTE,
  ...over,
});

const BEHIND = state({
  behind: 3,
  commits: [
    { sha: "abc1234", subject: "fix(console): keep the Inbox's reply target" },
    { sha: "def5678", subject: "feat(core): group the Inbox by Ticket" },
  ],
  notes: ["업데이트 알림을 헤더에 붙였습니다"],
  needs: ["deps", "console"],
});

const PREPARED = state({
  buildOwed: true,
  restartNeeded: true,
  versions: { ...BEHIND.versions, installed: BEHIND.versions.newest },
  prepare: { phase: "prepared", channel: "dev", to: "b".repeat(40), did: ["console"], at: NOW },
});

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Fix the build", status: "working", updatedAt: NOW }],
    entries: { main: [{ id: "m1", at: NOW, kind: "assistant", text: "an earlier answer" }], T1: [] },
  });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

/** A page on this host with the chip showing `next`, the focus refresh being how the page hears the host moved on. */
async function withChip(next: UpdateState | undefined, viewport: typeof DESKTOP, colorScheme: "light" | "dark" = "light"): Promise<{ page: Page; close: () => Promise<void> }> {
  server.setUpdate(next);
  const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport, { colorScheme });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  return { page, close: () => context.close() };
}

const chip = (page: Page) => page.textContent(".update-summary");

/** Opens the chip and waits for the popover's placement: React draws it one render after the click. */
async function openPopover(page: Page, bar: string): Promise<void> {
  await page.click(`${bar} .update-summary`);
  await page.waitForSelector(".update-popover", { state: "visible" });
  await page.waitForFunction(() => (document.querySelector(".update-popover") as HTMLElement | null)?.style.top !== "");
}
const colourOf = (page: Page) => page.$eval(".update-summary", (element) => getComputedStyle(element).color);

test("release restart is disclosed before submitting exactly the displayed pin", async () => {
  const versions = { installed: { tag: "v1.0.0" }, newest: { tag: "v1.1.0", pin: "chosen" } };
  const { page, close } = await withChip(state({ kind: "release", channel: "main", versions }), DESKTOP);
  try {
    await openPopover(page, ".tabbar");
    assert.match(String(await page.textContent(".update-popover")), /LaunchAgent 서비스와 supervisor가 재시작/);
    const posted = page.waitForRequest((req) => req.method() === "POST" && req.url().endsWith("/api/update"));
    await page.locator(".update-popover").getByRole("button", { name: "업데이트", exact: true }).click();
    assert.deepEqual((await posted).postDataJSON(), { action: "release-v1", pin: "chosen" });
  } finally { await close(); }
});

test("desktop: the chip counts the commits behind, and its popover lists what a person gets and what an update needs", async () => {
  const { page, close } = await withChip(BEHIND, DESKTOP);
  try {
    await page.waitForSelector(".update-summary");
    assert.equal(await chip(page), "새 커밋 3개");

    await openPopover(page, ".tabbar");
    assert.equal(await page.textContent(".update-heading"), "dev가 origin/dev보다 3개 커밋 뒤입니다");
    assert.deepEqual(await page.$$eval(".update-notes li", (rows) => rows.map((row) => row.textContent)), ["업데이트 알림을 헤더에 붙였습니다"]);
    assert.deepEqual(await page.$$eval(".update-commits li", (rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent))), [
      ["abc1234", "fix(console): keep the Inbox's reply target"],
      ["def5678", "feat(core): group the Inbox by Ticket"],
    ]);
    assert.deepEqual(await page.$$eval(".update-needs li", (rows) => rows.map((row) => row.textContent)), [
      "pnpm install --frozen-lockfile: pnpm-lock.yaml, pnpm-workspace.yaml 또는 package.json이 바뀌었습니다",
      "콘솔 빌드: packages/console이 바뀌었습니다",
    ]);
    assert.match(String(await page.textContent(".update-checked")), /3분 전 확인/);

    // Drawn over the page under the chip, whole: the body bar clips its own overflow.
    const box = await page.$eval(".update-popover", (popover) => popover.getBoundingClientRect().toJSON() as DOMRect);
    const summary = await page.$eval(".tabbar .update-summary", (element) => element.getBoundingClientRect().toJSON() as DOMRect);
    assert.ok(box.top >= summary.bottom, `the popover hangs under the chip: ${JSON.stringify({ box, summary })}`);
    assert.ok(box.left >= 0 && box.right <= DESKTOP.width, `and stays inside the window: ${JSON.stringify(box)}`);
  } finally {
    await close();
  }
});

test("Apply sends the full checkout range displayed by this tab", async () => {
  const { page, close } = await withChip(BEHIND, DESKTOP);
  try {
    await openPopover(page, ".tabbar");
    const request = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/update"));
    await page.locator(".update-popover").getByRole("button", { name: "업데이트", exact: true }).click();
    assert.deepEqual((await request).postDataJSON(), { action: "apply", base: "a".repeat(40), target: "b".repeat(40) });
  } finally {
    await close();
  }
});

for (const viewport of [DESKTOP, PHONE]) {
  test(`${viewport.width}px: a prepared update asks only when to restart and sends the chosen action`, async () => {
    const { page, close } = await withChip(PREPARED, viewport);
    try {
      const choices = ["지금 적용", "작업 종료 후 적용", "나중에"];
      await openPopover(page, ".tabbar");
      assert.equal(await page.textContent(".update-heading"), "준비 완료 · 적용하면 새 화면으로 전환됩니다");
      const popover = page.locator(".update-popover");
      const text = (await popover.textContent()) ?? "";
      assert.match(text, /재시작/);
      assert.doesNotMatch(text, /콘솔 빌드|지금 필요한 것|업데이트에 필요한 것/);
      const buttons = popover.getByRole("button");
      assert.deepEqual(await buttons.allTextContents(), choices);
      assert.ok(await popover.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
      const backgrounds = await buttons.evaluateAll((rows) => rows.map((row) => getComputedStyle(row).backgroundColor));
      assert.notEqual(backgrounds[0], backgrounds[1]);
      assert.equal(backgrounds[1], backgrounds[2]);
      for (const [index, body] of [{ action: "restart", when: "now" }, { action: "restart", when: "after-work" }, { action: "cancel" }].entries()) {
        const request = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/update"));
        await buttons.nth(index).click();
        assert.deepEqual((await request).postDataJSON(), body);
      }
    } finally {
      await close();
    }
  });
}

test("desktop: a note that already sits under a released version is not called Unreleased", async () => {
  // The host reads the added bullets of the whole incoming CHANGELOG diff, so a note can already be released (#564).
  // One heading has to be true of a released change and an unreleased one alike.
  const released = state({ behind: 2, notes: ["0.4.1에 릴리스된 변경"] });
  const { page, close } = await withChip(released, DESKTOP);
  try {
    await page.waitForSelector(".update-summary");
    await openPopover(page, ".tabbar");
    assert.deepEqual(await page.$$eval(".update-notes li", (rows) => rows.map((row) => row.textContent)), ["0.4.1에 릴리스된 변경"]);
    assert.equal(await page.textContent(".update-notes span"), "변경 사항", "the list says what it holds, not when it landed");
    assert.doesNotMatch(String(await page.textContent(".update-popover")), /Unreleased/, "no bullet is claimed to be unreleased");
  } finally {
    await close();
  }
});

test("desktop: an install and a build owed outrank the count, and up to date says so quietly", async () => {
  let owing = "";
  const owed = await withChip(state({ behind: 2, installOwed: true, buildOwed: true }), DESKTOP);
  try {
    await owed.page.waitForSelector(".update-summary");
    assert.equal(await chip(owed.page), "설치 필요 · 2개 뒤");
    owing = await colourOf(owed.page);
    await openPopover(owed.page, ".tabbar");
    assert.deepEqual(await owed.page.$$eval(".update-owed li", (rows) => rows.map((row) => row.textContent)), [
      "설치가 필요합니다: pnpm-lock.yaml로 설치된 상태가 아닙니다",
      "콘솔 빌드가 필요합니다: dist가 packages/console의 소스보다 오래됐습니다",
    ]);
  } finally {
    await owed.close();
  }

  const built = await withChip(state({ buildOwed: true }), DESKTOP);
  try {
    await built.page.waitForSelector(".update-summary");
    assert.equal(await chip(built.page), "빌드 필요");
  } finally {
    await built.close();
  }

  const current = await withChip(state(), DESKTOP);
  try {
    await current.page.waitForSelector(".update-summary");
    assert.equal(await chip(current.page), "최신");
    assert.notEqual(await colourOf(current.page), owing, "a checkout that owes nothing is not drawn as one that does");
    await openPopover(current.page, ".tabbar");
    assert.equal(await current.page.textContent(".update-heading"), "dev는 origin/dev와 같습니다");
    assert.equal(await current.page.$(".update-commits"), null, "nothing behind, so nothing to list");
  } finally {
    await current.close();
  }
});

test("desktop: a checkout that could not be compared says so instead of claiming to be current", async () => {
  const { page, close } = await withChip(state({ problem: "detached", fetchedAt: undefined }), DESKTOP);
  try {
    await page.waitForSelector(".update-summary");
    assert.equal(await chip(page), "확인 못 함");
    await openPopover(page, ".tabbar");
    assert.equal(await page.textContent(".update-heading"), "브랜치에 있지 않아 origin과 비교하지 않았습니다");
    assert.match(String(await page.textContent(".update-checked")), /origin에서 가져온 적이 없습니다/, "and when origin was last reached, which here is never");
  } finally {
    await close();
  }
});

test("desktop: a host that does not check draws no chip, and the frame it had is untouched", async () => {
  const { page, close } = await withChip(undefined, DESKTOP);
  try {
    await page.waitForSelector(".side-foot .identity-instance");
    assert.equal(await page.$(".update"), null, "no chip at all where the check is off");
    assert.equal(await page.textContent(".side-foot .identity-instance"), "console-test");
    assert.equal(await page.isVisible(".sidebar .left-tickets"), true, "the rest of the frame is where it was");
    assert.equal(await page.isVisible(".statusbar .conn-text"), true);
    assert.equal(await page.isVisible(".tabbar .body-tabs"), true);
  } finally {
    await close();
  }
});

test("phone: the chip sits in the top bar and its popover opens inside the window", async () => {
  const { page, close } = await withChip(BEHIND, PHONE, "dark");
  try {
    await page.waitForSelector(".tabbar .update-summary");
    assert.equal(await chip(page), "새 커밋 3개");
    await openPopover(page, ".tabbar");
    const box = await page.$eval(".update-popover", (popover) => popover.getBoundingClientRect().toJSON() as DOMRect);
    const summary = await page.$eval(".tabbar .update-summary", (element) => element.getBoundingClientRect().toJSON() as DOMRect);
    assert.ok(box.top >= summary.bottom, `the popover hangs under the chip: ${JSON.stringify({ box, summary })}`);
    assert.ok(box.left >= 0 && box.right <= PHONE.width && box.right - box.left >= 100, `and stays inside the window: ${JSON.stringify(box)}`);
    assert.equal(await page.textContent(".update-heading"), "dev가 origin/dev보다 3개 커밋 뒤입니다");
  } finally {
    await close();
  }
});


/** Every broken look rule in this state, as lines; empty when the chip and its popover follow them all. */
function broken(where: string, report: LookReport): string[] {
  const lines = (rule: string, items: readonly string[]) => items.map((item) => `${where}: ${rule}: ${item}`);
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
    ...(report.h1 === 1 ? [] : [`${where}: ${report.h1} h1 elements`]),
    ...(report.statusLines === 1 ? [] : [`${where}: ${report.statusLines} status lines`]),
  ];
}

for (const [viewport, rules] of [
  [DESKTOP, DESKTOP_RULES],
  [PHONE, PHONE_RULES],
] as const) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${viewport.width} wide, ${colorScheme}: the chip and its popover follow the look rules`, async () => {
      const { page, close } = await withChip(state({ behind: 3, installOwed: true, needs: ["deps", "console", "restart"], commits: BEHIND.commits, notes: BEHIND.notes }), viewport, colorScheme);
      try {
        const bar = ".tabbar";
        await page.waitForSelector(`${bar} .update-summary`);
        // A row fading in is measured once it has arrived, not half transparent: wait for every animation that ends.
        await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished.catch(() => undefined))));
        const found = broken("the chip", await page.evaluate(measureLook, rules));
        await openPopover(page, bar);
        await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished.catch(() => undefined))));
        found.push(...broken("the popover open", await page.evaluate(measureLook, rules)));
        assert.deepEqual(found, []);
      } finally {
        await close();
      }
    });
  }
}

/** Whether the chip's popover is open, as the disclosure's own state: a closed `details` hides what it holds. */
const opened = (page: Page) => page.$eval("details.update", (node) => (node as HTMLDetailsElement).open);
const settled = (page: Page, open: boolean) => page.waitForFunction((wanted) => (document.querySelector("details.update") as HTMLDetailsElement | null)?.open === wanted, open);

test("desktop: the popover closes when a person clicks anywhere else, and the chip opens it again", async () => {
  const { page, close } = await withChip(BEHIND, DESKTOP);
  try {
    await page.waitForSelector(".update-summary");
    await openPopover(page, ".tabbar");
    assert.equal(await opened(page), true);

    // A click inside is not a dismissal: a person reading the commit list keeps it open.
    await page.click(".update-commits li");
    assert.equal(await opened(page), true, "a click inside the popover leaves it open");

    // A click anywhere else on the page closes it, as a menu does: nothing has to be clicked twice to put it away.
    await page.click(".statusbar .conn-text");
    await settled(page, false);
    assert.equal(await page.isVisible(".update-summary"), true, "the chip is still there, saying what it said");
    assert.equal(await chip(page), "새 커밋 3개");

    // The same chip opens it again, and Escape closes it too.
    await openPopover(page, ".tabbar");
    assert.equal(await opened(page), true, "the chip reopens it");
    await page.keyboard.press("Escape");
    await settled(page, false);
  } finally {
    await close();
  }
});
