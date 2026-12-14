// Main draws one Ticket's consecutive Reports as one card: a single line while it is shut, its Reports in order once it
// is open, and a question it asked outside the fold. The grep here is about the page a person reads, at 1440 and 390:
// what is on the line, what a click shows, what a new Report does to the place being read, and where the Inbox lands.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { DESKTOP, type FakeEntry, launchBrowser, MAIN_IN_RIGHT, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";

const AT = 1_790_000_000_000;
let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
  if (dir === undefined) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), animations: "disabled", scale: "css" });
}

const interview = (questionId: string, text: string) => ({
  messages: [
    { version: "1.0", createSurface: { surfaceId: "interview:T1:4", catalogId: "https://example.org/pivot/catalogs/interview/v1" } },
    { version: "1.0", updateComponents: { surfaceId: "interview:T1:4", components: [
      { id: "root", component: "Interview", title: "배포 승인", children: [questionId] },
      { id: questionId, component: "Question", questionId, kind: "text" as const, text, blocking: true },
    ] } },
    { version: "1.0", updateDataModel: { surfaceId: "interview:T1:4", path: "/", value: {} } },
  ],
});

/** A day of Main as a person reads it: one Ticket reporting three times, an answer, then the run resuming. */
const MAIN: readonly FakeEntry[] = [
  { id: "p1", at: AT - 60_000, kind: "trigger", text: "0.4.0 릴리스를 준비해 줘. 배포는 하지 말고 준비까지만." },
  { id: "a1", at: AT - 55_000, kind: "assistant", text: "T-1로 진행하겠습니다. 검증과 롤백 준비까지만 하고 배포는 멈춥니다." },
  { id: "r1", at: AT - 50_000, kind: "report", text: "report 1", report: { ticketId: "T1", seq: 1, receivedAt: AT - 50_000, state: "progress", text: "dev의 변경 범위와 릴리스 체크리스트를 읽고 있습니다." } },
  { id: "r2", at: AT - 40_000, kind: "report", text: "report 2", report: { ticketId: "T1", seq: 2, receivedAt: AT - 40_000, state: "progress", text: "사용자가 알아야 할 변경과 내부 변경을 나눴습니다." } },
  { id: "r3", at: AT - 30_000, kind: "report", text: "report 3", report: { ticketId: "T1", seq: 3, receivedAt: AT - 30_000, state: "ready", text: "릴리스 준비를 마쳤습니다.", evidence: "정적 검사와 릴리스 테스트를 통과했습니다." } },
  { id: "a2", at: AT - 25_000, kind: "assistant", text: "준비는 끝났고 배포하지 않았습니다." },
  { id: "r4", at: AT - 20_000, kind: "report", text: "report 4", report: { ticketId: "T1", seq: 4, receivedAt: AT - 20_000, state: "blocked", text: "호환성 안내 문구를 확정해 주세요.", interview: interview("q1", "호환성 안내 문구를 확정해 주세요.") } },
  { id: "t1", at: AT - 18_000, kind: "tool_call", tool: "bash", callId: "c1", args: JSON.stringify({ command: "pnpm run check:static" }) },
  { id: "t2", at: AT - 17_000, kind: "tool_result", tool: "bash", callId: "c1", text: "ok" },
  { id: "r5", at: AT - 10_000, kind: "report", text: "report 5", report: { ticketId: "T1", seq: 5, receivedAt: AT - 10_000, state: "progress", text: "안내 문구를 반영했습니다.", note: true } },
];

const LIST = [{ ticketId: "T1", title: "0.4.0 릴리스 준비", status: "blocked", updatedAt: AT, questions: [
  { id: "q1", text: "호환성 안내 문구를 확정해 주세요.", blocking: true, askedAt: AT - 20_000 },
  // A Report from before Interviews: its question is only the Ticket's record of it, tied to its place in the count.
  { id: "q2", reportSeq: 5, text: "범위를 릴리스 준비로 확정할까요?", blocking: false, askedAt: AT - 9_000 },
] }];

test("a delayed progress Report precedes idle and the folded heading stays idle", async () => {
  const main: FakeEntry[] = [
    { id: "1", at: AT, kind: "report", report: { ticketId: "T1", seq: 3, receivedAt: AT, state: "idle", text: "idle" } },
    { id: "2", at: AT + 10, kind: "report", report: { ticketId: "T1", seq: 1, receivedAt: AT - 1, state: "progress", text: "queued" } },
    { id: "3", at: AT, kind: "report", report: { ticketId: "T1", seq: 2, receivedAt: AT, state: "progress", text: "same millisecond" } },
  ];
  const fixture = await startConsole({ tickets: LIST, entries: { main } });
  const { context, page } = await openConsole(browser, `${fixture.url}#/main`, DESKTOP, { storage: MAIN_IN_RIGHT });
  try {
    const group = page.locator('.conv[data-view="main"] .report-group');
    const head = group.locator(".report-group-head");
    assert.match((await head.textContent()) ?? "", /대기/);
    await head.click();
    assert.deepEqual(await group.locator(".report-item").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-report-seq"))), ["1", "2", "3"]);
  } finally {
    await context.close();
    await fixture.close();
  }
});

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`${name}: a Ticket's consecutive Reports are one card that starts shut, opens to all of them, and keeps the place being read`, async () => {
    const fixture = await startConsole({ tickets: LIST, entries: { main: MAIN } });
    const { context, page } = await openConsole(browser, `${fixture.url}#/main`, viewport, { storage: MAIN_IN_RIGHT });
    try {
      if (viewport.width === PHONE.width) await page.click(".drawer-right-toggle");
      const groups = page.locator('.conv[data-view="main"] .report-group');
      await groups.first().waitFor();
      // A person, an answer, then the run: the Reports of one Ticket with nothing between them are one card.
      assert.deepEqual(await groups.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-report-ticket"))), ["T1", "T1", "T1"], "each run of Reports is its own card");
      assert.deepEqual(await groups.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-report-count"))), ["3", "1", "1"]);

      const head = groups.first().locator(".report-group-head");
      const line = (await head.textContent()) ?? "";
      assert.match(line, /T-1/, "the Ticket's id");
      assert.match(line, /0\.4\.0 릴리스 준비/, "its title");
      assert.match(line, /완료/, "the state of the last Report in the run");
      assert.match(line, /3건/);
      assert.match(line, /열기/);
      assert.equal(await head.getAttribute("aria-expanded"), "false", "a group starts shut");
      assert.equal(await groups.first().locator(".report-item").count(), 0, "a shut group draws none of its Reports");
      // The question is outside the fold: what is being asked, and the way into the Report that asked it.
      const pointer = groups.nth(1).locator(".report-pointer");
      assert.equal(await pointer.getAttribute("data-pointer"), "waiting", "the Ticket still lists the question open");
      assert.match((await pointer.textContent()) ?? "", /답변 대기/);
      assert.match((await pointer.textContent()) ?? "", /호환성 안내 문구/, "the question itself, not only that there is one");
      assert.equal(await groups.nth(1).locator(".report-item").count(), 0, "and its Report is still behind the fold");
      assert.match((await groups.nth(1).locator(".report-group-head").textContent()) ?? "", /계속/, "the run after Main's own steps is a resumption");
      // A question a Report carried before Interviews existed still points at it, from a shut card.
      const stored = groups.nth(2).locator(".report-pointer");
      assert.equal(await stored.getAttribute("data-pointer"), "waiting", "the Ticket still lists the stored question open");
      assert.match((await stored.textContent()) ?? "", /범위를 릴리스 준비로 확정할까요\?/, "the question text comes from the Ticket's record");
      assert.match((await stored.textContent()) ?? "", /질문 보고 #5/, "and it links the Report that asked it");
      await shot(page, `main-report-groups-${name}-shut`);

      await head.click();
      assert.equal(await head.getAttribute("aria-expanded"), "true");
      assert.deepEqual(await groups.first().locator(".report-item").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-report-seq"))), ["1", "2", "3"], "oldest first, each with its place in the count");
      assert.doesNotMatch((await head.textContent()) ?? "", /열기$/, "the line now offers the fold it just made");
      assert.match((await head.textContent()) ?? "", /완료/, "the head keeps the state its run ended at, opened or not");
      assert.equal(await groups.first().locator(".report-item.report-ready").count(), 1, "a finished Report keeps its own tone inside the run");
      assert.equal(await groups.first().locator(".report-item.report-note").count(), 0);
      assert.equal(await groups.first().locator(".report-ref").count(), 1, "only the finished Report links to its own document");
      await groups.nth(2).locator(".report-group-head").click();
      assert.equal(await groups.nth(2).locator(".report-item.report-note").count(), 0, "the stored note has no separate kind");
      await shot(page, `main-report-groups-${name}-open`);

      // The Report's own document is one click from the item, and the group stays where it was.
      await groups.first().locator(".report-ref").last().click();
      await page.waitForSelector('.report-page[data-report-view="report:T1:3"]');
      assert.equal(await page.locator('.conv[data-view="main"] .report-group').count(), 3, "the group is not rebuilt by opening a document");

      // A Report that arrives while the run is open joins that card, and the line being read does not move.
      // A phone's transcript is a drawer, which opening the document shut: the place is measured where it stays up.
      const anchor = viewport.width === PHONE.width ? null : await groups.first().boundingBox();
      fixture.push("main", [{ id: "r6", at: AT + 1_000, kind: "report", text: "report 6", report: { ticketId: "T1", seq: 6, receivedAt: AT + 1_000, state: "progress", text: "마지막 정리를 하고 있습니다." } }]);
      await page.waitForFunction(() => document.querySelectorAll('.conv[data-view="main"] .report-group [data-report-seq="6"]').length >= 1);
      assert.equal(await groups.nth(2).locator(".report-item").count(), 2, "the new Report joined the run that was open");
      if (anchor !== null) {
        const moved = await groups.first().boundingBox();
        assert.ok(moved !== null);
        assert.ok(Math.abs(moved.y - anchor.y) < 2, `the card being read stayed put (${anchor.y} -> ${moved.y})`);
      }

      // A narrower window rewraps the same line without letting it run off the side.
      await page.setViewportSize({ width: 390, height: 844 });
      const overflow = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>('.conv[data-view="main"] .conv-scroller');
        return scroller === null ? -1 : scroller.scrollWidth - scroller.clientWidth;
      });
      assert.equal(overflow, 0, "the shut card wraps at 390 instead of scrolling sideways");
    } finally {
      await context.close();
      await fixture.close();
    }
  });

  test(`${name}: each kind of Report is named on its card and drawn in its own colour`, async () => {
    // One Report of every kind the console knows, each its own card: the palette is what a person scans Main by. The title
    // is the Ticket's own, so the line reads what a Report is, whose it is, and what it is called.
    const KINDS = [
      { ticket: "K1", state: "progress", kind: "progress", word: "진행", title: "릴리스 준비 점검" },
      { ticket: "K2", state: "progress", note: true, kind: "progress", word: "진행", title: "캐시 만료 조사" },
      { ticket: "K3", state: "blocked", asks: true, kind: "question", word: "질문", title: "마이그레이션 승인" },
      { ticket: "K4", state: "ready", kind: "ready", word: "완료", title: "회귀 테스트 정리" },
      { ticket: "K5", state: "blocked", kind: "blocked", word: "승인 대기", title: "배포 순서 확정" },
      { ticket: "K6", state: "idle", kind: "idle", word: "대기", title: "다음 주기 대기" },
      { ticket: "K7", state: "failed", kind: "failed", word: "실패", title: "링커 오류 수정" },
      { ticket: "K8", state: "dropped", kind: "dropped", word: "중단", title: "문서 이전 취소" },
    ] as const;
    const fixture = await startConsole({
      tickets: KINDS.map((each) => ({
        ticketId: each.ticket, title: each.title, status: "working", updatedAt: AT,
        ...("asks" in each ? { questions: [{ id: `${each.ticket}-q`, text: `${each.word} 확인이 필요합니다.`, blocking: true, askedAt: AT }] } : {}),
      })),
      entries: { main: KINDS.map((each, index) => ({
        id: `k${index}`, at: AT - 60_000 + index * 1_000, kind: "report", text: `report ${index}`,
        report: {
          ticketId: each.ticket, seq: 1, receivedAt: AT - 60_000 + index * 1_000, state: each.state, text: `${each.word} 보고 본문입니다.`,
          ...("note" in each ? { note: true } : {}),
          ...("asks" in each ? { interview: interview(`${each.ticket}-q`, `${each.word} 확인이 필요합니다.`) } : {}),
        },
      })) },
    });
    try {
      // The kinds are read in both appearances: the palette is a light and a dark set of the same roles, and a badge has
      // to be a colour as well as a word in each of them.
      for (const colorScheme of ["light", "dark"] as const) {
        const shown = await openConsole(browser, `${fixture.url}#/main`, viewport, { colorScheme, storage: MAIN_IN_RIGHT });
        try {
          const seen = shown.page;
          if (viewport.width === PHONE.width) await seen.click(".drawer-right-toggle");
          const chips = seen.locator('.conv[data-view="main"] .report-group-head .report-kind');
          await chips.first().waitFor();
          assert.deepEqual(
            await chips.evaluateAll((nodes) => nodes.map((node) => `${node.getAttribute("data-report-kind")}:${node.textContent}`)),
            KINDS.map((each) => `${each.kind}:${each.word}`),
            `${colorScheme}: each card names the kind of the Report it last drew, in the console's language`,
          );
          // The line reads what a Report is, then whose it is, then what it is called: the badge goes before the alias.
          assert.deepEqual(
            await seen.locator('.conv[data-view="main"] .report-group-head').evaluateAll((nodes) => nodes.map((node) => {
              const at = (selector: string) => [...node.children].findIndex((child) => child.matches(selector));
              return at(".report-kind") >= 0 && at(".report-kind") < at(".group-ticket") && at(".group-ticket") < at(".group-title");
            })),
            KINDS.map(() => true),
            `${colorScheme}: the kind leads the card's line, before the Ticket's alias, and its title follows`,
          );
          assert.deepEqual(
            await seen.locator('.conv[data-view="main"] .report-group-head .group-title').evaluateAll((nodes) => nodes.map((node) => node.textContent)),
            KINDS.map((each) => each.title),
            `${colorScheme}: and the Ticket's title is on that same line, not summed up by the badge`,
          );
          // Every badge is filled with its kind's colour, so a kind is a colour as well as a word, and the word is not
          // the only thing holding the meaning: the wash is measured against the card it sits on.
          assert.deepEqual(
            await chips.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor !== getComputedStyle(node.closest(".report-group") as Element).backgroundColor)),
            KINDS.map(() => true),
            `${colorScheme}: every kind's badge is tinted, not plain text on the card`,
          );
          const color = await chips.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color));
          const of = (kind: (typeof KINDS)[number]["kind"]): string => color[KINDS.findIndex((each) => each.kind === kind)] as string;
          assert.equal(color[0], color[1], `${colorScheme}: stored progress and note use one interim colour`);
          assert.equal(new Set([of("progress"), of("question"), of("ready"), of("failed")]).size, 4, `${colorScheme}: interim, question and outcomes retain distinct colours`);
          assert.notEqual(of("idle"), of("dropped"), `${colorScheme}: an idle run and a cancelled one are told apart too`);
          assert.equal(of("question"), of("blocked"), `${colorScheme}: a question and an approval share the amber of what waits on the person`);
          await shot(seen, `main-report-kinds-${name}-${colorScheme}`);

          // A wider window reads the same badges on one line: the label is the card's, not only its title's.
          if (viewport.width === DESKTOP.width) {
            await seen.setViewportSize({ width: 1440, height: 900 });
            assert.equal(await chips.count(), KINDS.length, `${colorScheme}: every kind still has its badge at 1440`);
            await shot(seen, `main-report-kinds-wide-${colorScheme}`);
          }

          // The Report inside the card says its kind as well: the card is a summary, not the only place a kind is named.
          const note = seen.locator('.conv[data-view="main"] .report-group[data-report-ticket="K2"]');
          await note.locator(".report-group-head").click();
          const inside = note.locator('.report-item [data-report-kind]');
          assert.equal(await inside.textContent(), "진행", "the stored note inside the card is a progress report");
          assert.equal(await inside.evaluate((node) => getComputedStyle(node).color), of("progress"), "in the same colour the card used for it");
          await shot(seen, `main-report-kinds-${name}-${colorScheme}-open`);
          const overflow = await seen.evaluate(() => {
            const scroller = document.querySelector<HTMLElement>('.conv[data-view="main"] .conv-scroller');
            return scroller === null ? -1 : scroller.scrollWidth - scroller.clientWidth;
          });
          assert.equal(overflow, 0, "a card named by a badge still wraps at 390 instead of scrolling sideways");
        } finally {
          await shown.context.close();
        }
      }
    } finally {
      await fixture.close();
    }
  });

  test(`${name}: an Inbox arrival opens the group it sits in and marks that Report`, async () => {
    const fixture = await startConsole({
      tickets: [{ ticketId: "T1", title: "0.4.0 릴리스 준비", status: "completed", updatedAt: AT, latestReport: { state: "ready", text: "릴리스 준비를 마쳤습니다.", receivedAt: AT - 30_000, seq: 3 } }],
      entries: { main: MAIN.slice(0, 6) },
    });
    const { context, page } = await openConsole(browser, `${fixture.url}#/ticket/T1`, viewport as Viewport);
    try {
      if (viewport.width === PHONE.width) await page.click(".drawer-left-toggle");
      await page.waitForSelector('.inbox-report[data-inbox-report="T1"]');
      await shot(page, `main-report-groups-${name}-inbox`);
      await page.click('.inbox-report[data-inbox-report="T1"]');
      await page.waitForSelector('.report-page[data-report-view="report:T1:3"] .report-body');
      // Main is the other way into the transcript, and the way the Inbox lands a person on the Report it named.
      await page.click('.location-bar .report-action:has-text("Main 대화로")');
      const marked = page.locator('.conv[data-view="main"] .report-group [data-report-focus]');
      await marked.waitFor();
      assert.equal(await marked.getAttribute("data-report-seq"), "3", "the Report the Inbox named, not the run's first");
      assert.ok(await page.locator('.conv[data-view="main"] .report-group-head[aria-expanded="true"]').count() >= 1, "its group was opened to show it");
      await shot(page, `main-report-groups-${name}-focused`);

      // The card's own line carries its first Report's key, so a Report inside it is found by the item, not the card.
      await page.goto(`${fixture.url}#/report/T1/1`);
      const interim = page.locator('.report-page[data-report-view="report:T1:1"] .report-body');
      await interim.waitFor();
      assert.equal(await interim.textContent(), "dev의 변경 범위와 릴리스 체크리스트를 읽고 있습니다.");
      await page.click('.location-bar .report-action:has-text("Main 대화로")');
      const first = page.locator('.conv[data-view="main"] .report-group [data-report-focus]');
      await first.waitFor();
      assert.equal(await first.getAttribute("data-report-seq"), "1");
      assert.equal(await first.evaluate((node) => node.classList.contains("report-item")), true, "the Report is marked, not the whole card");
      assert.equal(await page.locator('.conv[data-view="main"] .report-group[data-report-focus]').count(), 0, "the card itself is not what the Inbox pointed at");
    } finally {
      await context.close();
      await fixture.close();
    }
  });
}
