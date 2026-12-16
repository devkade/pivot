// Emphasis markers in the built page: every drawn badge starts its own line as first visible content in Main's
// answers, a Ticket's answer and a Report document; automatic structured labels do the same; stored text, code, links
// and tables stay intact; and a stale access catalog is refreshed when the host swaps or the first read failed.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import { reportOf } from "@pivot/core";
import { completionBlocks, lowerReportSurface } from "@pivot/core/testing";
import type { ReportCompletion } from "@pivot/extension-api";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole, type Viewport } from "./page.ts";

const AT = 1_790_000_000_000;
const SHOTS = process.env.PIVOT_REPORT_SCREENSHOT_DIR;
const CATALOGS = [{ id: "pivot.emphasis.v1", terms: [
  { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
  { key: "Fixed", role: "prose", level: "ok", aliases: ["고침"] },
  { key: "Passed", role: "prose", level: "ok", aliases: ["통과"] },
  { key: "Implemented", role: "prose", level: "work", aliases: ["구현"] },
  { key: "Observed", role: "prose", level: "ok", aliases: ["직접 확인"] },
  { key: "Needs_you", role: "prose", level: "attention", aliases: ["확인 필요"] },
  { key: "Unverified", role: "prose", level: "attention", aliases: ["미검증"] },
  { key: "Decision", role: "prose", level: "attention", aliases: ["결정 필요"] },
] }];

const explicit = [
  "{{구현}} {{직접 확인}} 설명. 한국어 답변은 이제 표시까지 한국어로 씁니다. 문장 가운데 {{완료}} 마커.",
  "",
  "첫 줄",
  "둘째 줄 {{확인 필요}} 뒤",
  "",
  "- {{고침}} 마커 57개에 한국어 낱말을 붙였습니다.",
  "- {{통과}} 관련 테스트 117개와 CI 9/9 통과",
  "- 일반 {{완료}} 항목",
  "",
  "| 항목 | 결과 |",
  "| --- | --- |",
  "| {{완료}} 표 | 셀 {{통과}} 뒤 |",
  "",
  "`{{완료}}` [{{완료}}](https://example.org) {{없는 말}}",
].join("\n");

const completion: ReportCompletion = {
  version: "completion/1",
  kind: "implementation",
  issue: "보고서 상태 표시가 문장과 섞였습니다.",
  cause: "강조 표지를 문장 가운데 두었습니다.",
  observations: [{ claim: "테스트가 통과했습니다.", source: "node --test", output: "117 pass" }],
  preview: { before: "이전 화면", after: "이후 화면", mode: "observed" },
  decision: "같은 줄 첫머리 규칙을 유지합니다.",
  limits: "실제 배포 환경은 확인하지 않았습니다.",
};
const reportSurface = lowerReportSurface({
  ticketId: "T1",
  seq: 1,
  text: "보고 내용을 정리했습니다.",
  evidence: "117 pass",
  body: completionBlocks(completion, true),
  parts: undefined,
  picture: undefined,
});
const reportData = { ticketId: "T1", state: "ready" as const, seq: 1, at: AT + 2_000, text: "보고 내용을 정리했습니다.", evidence: "117 pass", surface: reportSurface };
const reportEntry = { id: "r1", at: AT + 2_000, kind: "report", text: "보고 내용을 정리했습니다.", ...reportOf(reportData) };
const fixture = {
  tickets: [{ ticketId: "T1", title: "강조 표지 줄바꿈", status: "working", updatedAt: AT + 2_000 }],
  entries: {
    main: [
      { id: "u1", at: AT, kind: "user", text: "상태를 알려줘" },
      { id: "a1", at: AT + 1_000, kind: "assistant", text: explicit },
      reportEntry,
    ],
    T1: [
      { id: "t1", at: AT, kind: "user", text: "작업해 주세요" },
      { id: "t2", at: AT + 1_000, kind: "assistant", text: explicit },
      reportEntry,
    ],
  },
};

let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), animations: "disabled", scale: "css" });
}

interface MarkerLine {
  readonly text: string;
  readonly top: number;
  readonly hasTextBefore: boolean;
  readonly listStyle: string | null;
  readonly firstLineOfItem: boolean;
}

/** For every drawn badge: visible text before it on the same visual line, and its list marker when it starts an item. */
function markerLines(root: HTMLElement): readonly MarkerLine[] {
  const fragments: { readonly node: Text; readonly rects: readonly DOMRect[] }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!/\S/u.test(node.data) || node.parentElement?.closest(".sr-only") !== null) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    if (rects.length > 0) fragments.push({ node, rects });
  }
  const markers = [...root.querySelectorAll<HTMLElement>("strong[data-level]")];
  const out: MarkerLine[] = [];
  for (const marker of markers) {
    const visible: { readonly text: string; readonly rect: DOMRect }[] = [];
    const inside = document.createTreeWalker(marker, NodeFilter.SHOW_TEXT);
    while (inside.nextNode()) {
      const node = inside.currentNode as Text;
      if (!/\S/u.test(node.data) || node.parentElement?.closest(".sr-only") !== null) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = [...range.getClientRects()].filter((item) => item.width > 0 && item.height > 0)[0];
      if (rect !== undefined) visible.push({ text: node.data.trim(), rect });
    }
    const first = visible[0];
    if (first === undefined) continue;
    const top = first.rect.top;
    const bottom = first.rect.bottom;
    const left = first.rect.left;
    const hasTextBefore = fragments.some((fragment) => {
      if (marker.contains(fragment.node) || fragment.node.parentElement?.closest("strong[data-level]") !== null) return false;
      return fragment.rects.some((rect) => {
        const overlap = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
        return overlap > Math.min(rect.height, bottom - top) * 0.5 && rect.left < left - 1;
      });
    });
    const li = marker.closest("li");
    const listStyle = li === null ? null : getComputedStyle(li).listStyleType;
    const firstLineOfItem = li !== null && Math.abs(top - li.getBoundingClientRect().top) < Math.max(10, first.rect.height);
    out.push({ text: visible.map((item) => item.text).join(" "), top: Math.round(top), hasTextBefore, listStyle, firstLineOfItem });
  }
  return out;
}

async function expectMarkersStartLines(scope: Locator, expected: readonly string[], where: string): Promise<readonly MarkerLine[]> {
  const lines = (await scope.locator("strong[data-level]").count()) === 0 ? [] : await scope.evaluate(markerLines);
  assert.deepEqual(lines.map((line) => line.text), expected, `${where}: every drawn marker is checked`);
  for (const line of lines) {
    assert.equal(line.hasTextBefore, false, `${where}: ${line.text} has no prose, bullet, dash or label before it on its line`);
    assert.ok(!(line.firstLineOfItem && line.listStyle !== null && line.listStyle !== "none"), `${where}: ${line.text} has no bullet or dash before it`);
  }
  return lines;
}


const viewports: readonly { readonly viewport: Viewport; readonly name: string }[] = [
  { viewport: DESKTOP, name: "desktop" },
  { viewport: PHONE, name: "phone" },
];

for (const { viewport, name } of viewports) {
  test(`${viewport.width} wide: Main and Ticket answers and a Report document start every badge on its own line`, async () => {
    const server = await startConsole({ ...fixture, catalogs: CATALOGS });
    try {
      const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
      try {
        const row = page.locator(".conv[data-view='main'] .row.assistant .prose").first();
        await row.waitFor();
        const head = page.locator(".conv[data-view='main'] .report-group-head").first();
        if ((await head.count()) > 0 && (await head.getAttribute("aria-expanded")) === "false") await head.click();
        await page.waitForSelector(".conv[data-view='main'] .report-surface");
        const mainLines = await expectMarkersStartLines(row, ["구현", "직접 확인", "완료", "확인 필요", "고침", "통과", "완료", "완료", "통과"], "Main answer");
        assert.ok(Math.abs(mainLines[0]!.top - mainLines[1]!.top) <= 1, "the consecutive start-of-line marker group stays on one line");
        const mainText = (await row.textContent()) ?? "";
        for (const part of ["설명", "첫 줄", "둘째 줄", "문장 가운데", "일반", "완료 마커", "항목"]) assert.ok(mainText.includes(part), `the answer keeps ${part}`);
        assert.match(await row.locator("p", { hasText: "첫 줄" }).innerHTML(), /첫 줄<br>둘째 줄<br><strong data-level="attention"[^>]*>.*확인 필요.*<\/strong> 뒤/u, "the answer's own line break stays and the mid-line marker opens the next line");
        assert.equal(await row.locator("code").first().textContent(), "{{완료}}", "code keeps its literal marker");
        assert.equal(await row.locator("a").first().textContent(), "{{완료}}", "a link label keeps its literal marker");
        assert.match(mainText, /\{\{없는 말\}\}/u);
        assert.equal(await row.locator("table").count(), 1, "the table stays a table");
        const report = page.locator(".conv[data-view='main'] .report-surface").first();
        await expectMarkersStartLines(report, ["직접 확인", "미검증", "결정 필요"], "Main Report surface");
        const order = ["이전 화면", "이후 화면", "문제", "직접 확인", "미검증", "결정 필요"];
        const reportText = (await report.textContent()) ?? "";
        let last = -1;
        for (const part of order) {
          const at = reportText.indexOf(part);
          assert.ok(at > last, `${part} stays in the Report's order`);
          last = at;
        }
        await shot(page, `emphasis-main-${name}`);
        // The Ticket's own conversation draws the same Executor answer and Report surface.
        await page.evaluate(() => { location.hash = "#/ticket/T1"; });
        const ticketRow = page.locator(".conv[data-view='ticket:T1'] .row.assistant .prose").first();
        await ticketRow.waitFor();
        const ticketLines = await expectMarkersStartLines(ticketRow, ["구현", "직접 확인", "완료", "확인 필요", "고침", "통과", "완료", "완료", "통과"], "Ticket answer");
        assert.ok(Math.abs(ticketLines[0]!.top - ticketLines[1]!.top) <= 1, "the Ticket answer keeps its consecutive marker group on one line");
        const ticketReport = page.locator(".conv[data-view='ticket:T1'] .report-surface").first();
        await expectMarkersStartLines(ticketReport, ["직접 확인", "미검증", "결정 필요"], "Ticket Report surface");
        await shot(page, `emphasis-ticket-${name}`);
        // The standalone Report document reloads directly with the same line starts and order.
        await page.goto(`${server.url}#/report/T1/1`);
        await page.waitForSelector(".report-doc .report-surface");
        await page.reload();
        await page.waitForSelector(".report-doc .report-surface");
        const documentReport = page.locator(".report-doc .report-surface").first();
        await expectMarkersStartLines(documentReport, ["직접 확인", "미검증", "결정 필요"], "Report document");
        await shot(page, `emphasis-report-${name}`);
      } finally {
        await context.close();
      }
    } finally {
      await server.close();
    }
  });
}

test("disabled emphasis keeps plain labels and enabling it refreshes the built page's stale catalogs", async () => {
  const server = await startConsole(fixture);
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
    try {
      const row = page.locator(".conv[data-view='main'] .row.assistant .prose").first();
      await row.waitFor();
      const head = page.locator(".conv[data-view='main'] .report-group-head").first();
      if ((await head.count()) > 0 && (await head.getAttribute("aria-expanded")) === "false") await head.click();
      await page.waitForSelector(".conv[data-view='main'] .report-surface");
      assert.equal(await row.locator("strong[data-level]").count(), 0, "with the extension off no badge is drawn");
      const offText = (await page.locator(".conv[data-view='main'] .report-surface").first().textContent()) ?? "";
      assert.match(offText, /검증 범위/);
      assert.match(offText, /다음 판단/);
      assert.doesNotMatch(offText, /\{\{attention:/, "fallback labels are plain without a catalog");
      // The host now publishes the live catalog (as a swap does) and the open follow reconnects.
      server.setCatalogs(CATALOGS);
      server.dropFollows();
      await page.waitForFunction(() => document.querySelectorAll(".conv[data-view='main'] .row.assistant .prose strong[data-level]").length === 9);
      await page.waitForFunction(() => document.querySelectorAll(".conv[data-view='main'] .report-surface strong[data-level]").length === 3);
      await expectMarkersStartLines(page.locator(".conv[data-view='main'] .row.assistant .prose").first(), ["구현", "직접 확인", "완료", "확인 필요", "고침", "통과", "완료", "완료", "통과"], "enabled Main after swap");
      await expectMarkersStartLines(page.locator(".conv[data-view='main'] .report-surface").first(), ["직접 확인", "미검증", "결정 필요"], "enabled Report after swap");
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});

test("a first /api/access read that fails at boot is retried when the follow opens, never leaving raw Korean markers", async () => {
  const server = await startConsole({ ...fixture, catalogs: CATALOGS });
  try {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
    try {
      let reads = 0;
      await page.route("**/api/access", async (route) => {
        reads += 1;
        if (reads === 1) return route.fulfill({ status: 503, json: { error: "unavailable", message: "host restarting" } });
        return route.continue();
      });
      await page.reload();
      await page.waitForSelector(".conv[data-view='main'] .row.assistant .prose strong[data-level]");
      const retried = page.locator(".conv[data-view='main'] .row.assistant .prose").first();
      assert.equal(await retried.locator("strong[data-level]").count(), 9, "the retried read draws every Korean marker instead of raw braces");
      const retriedLines = await expectMarkersStartLines(retried, ["구현", "직접 확인", "완료", "확인 필요", "고침", "통과", "완료", "완료", "통과"], "boot retry");
      assert.ok(Math.abs(retriedLines[0]!.top - retriedLines[1]!.top) <= 1, "the retried answer keeps its consecutive marker group on one line");
      await shot(page, "emphasis-stale-desktop");
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
  }
});
