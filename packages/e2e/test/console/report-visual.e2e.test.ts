// Visual-first Reports in the built page against the real host: a completion Report leads with its conclusion and
// visual evidence, folds raw observations, command output and long changes, keeps complete evidence reachable, and an
// explicit unavailable note draws no picture. The core lowering is the real one; the host serves the stored entries.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import { reportOf } from "@pivot/core";
import { completionBlocks, checkReportBody, lowerReportSurface, prepareReportVisual } from "@pivot/core/testing";
import type { ReportBlock, ReportCompletion } from "@pivot/extension-api";
import { DESKTOP_RULES, measureLook, PHONE_RULES } from "./look.ts";
import { launchBrowser, MAIN_IN_RIGHT, openConsole, startConsole, type Viewport } from "./page.ts";

const AT = 1_790_000_000_000;
const TICKET = ".conv[data-view='ticket:T1']";
const DIR = process.env.PIVOT_REPORT_SCREENSHOT_DIR;

let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function expectLook(page: Page, width: number, where: string): Promise<void> {
  const report = await page.evaluate(measureLook, width <= 720 ? PHONE_RULES : DESKTOP_RULES);
  assert.deepEqual(
    { contrast: report.contrast, type: report.type, spacing: report.spacing, targets: report.targets, overflow: report.overflow, live: report.liveRegions, uppercase: report.uppercase, backgrounds: report.backgrounds, unnamed: report.unnamed },
    { contrast: [], type: [], spacing: [], targets: [], overflow: [], live: [], uppercase: [], backgrounds: [], unnamed: [] },
    `${where} keeps the console's look rules`,
  );
}

async function shot(page: Page, name: string): Promise<void> {
  if (DIR === undefined) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await mkdir(DIR, { recursive: true });
  await page.screenshot({ path: join(DIR, `${name}.png`), animations: "disabled", scale: "css" });
}

const completion: ReportCompletion = {
  version: "completion/1",
  kind: "implementation",
  issue: "보고 첫 화면이 결론과 긴 원문 사이에 묻혔습니다.",
  cause: "완료 보고가 코드 블록과 원문 관찰을 먼저 펼쳐 보여 주었습니다.",
  observations: [
    { claim: "시각 자료를 먼저 두면 결론과 근거가 같은 화면에 보입니다.", source: "pnpm bench", output: "measured-output-unique: before=12 after=24" },
  ],
  preview: { before: "before=12 req/s", after: "after=24 req/s", mode: "observed" },
  decision: "첫 화면 규칙을 완료 보고 제출 계약에 넣습니다.",
  limits: "합성 측정값이며 실제 운영 트래픽은 재지 않았습니다.",
};

const chart = {
  type: "chart", variant: "bar", title: "처리량 비교", xLabel: "빌드", yLabel: "req/s",
  categories: ["이전", "이후"],
  series: [{ name: "queue", values: [12, 24] }],
} as const;

const longLines = Array.from({ length: 10 }, (_, index) => `+ visual line ${index + 1}`);

const authored: readonly ReportBlock[] = checkReportBody([
  { kind: "picture", picture: chart },
  { kind: "markdown", text: "그래프는 **두 배**가 된 처리량을 보여 줍니다." },
  { kind: "commands", items: [{ command: "pnpm run check:static", output: ["typecheck ok", "lint ok", "measured-output-unique"] }] },
  { kind: "changed", lines: longLines, files: ["src/report-surface.ts", "src/report-visual.ts", "src/report-blocks.tsx", "src/tools.ts", "src/core-api.ts"] },
  { kind: "markdown", text: "결정: 첫 화면 규칙을 제출 계약에 넣습니다." },
]);

// Exactly what report.ts assembles for a completion Report with a picture lead: the picture is promoted before the
// completion's own blocks, and the observation raw is also present in evidence for the global fold.
const preparedAuthored = prepareReportVisual({ completion, body: authored }).body ?? authored;
const rendered = [preparedAuthored[0]!, ...completionBlocks(completion, true), ...preparedAuthored.slice(1)];
const visualSurface = lowerReportSurface({
  ticketId: "T1", seq: 1, text: "완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다.\nchecks: pass",
  evidence: "pnpm bench\nmeasured-output-unique: before=12 after=24\n\nfull check log line",
  body: rendered, parts: undefined, picture: undefined,
});

const unavailableReason = "실패가 화면이 그려지기 전에 났고 브라우저를 실행할 수 없어 캡처할 시각 자료가 없습니다.";
const failedCompletion = {
  version: "completion/1", kind: "failed", issue: "개발 서버가 시작하지 않았습니다.", cause: "포트가 이미 사용 중이었습니다.",
  observations: [{ claim: "개발 서버가 종료 코드 1로 끝났습니다.", source: "pnpm dev", output: "EADDRINUSE: port 5173" }],
  decision: "사용 중인 프로세스를 정리한 뒤 다시 실행합니다.", limits: "수정 후 재실행은 하지 않았습니다.",
} satisfies ReportCompletion;
const failedAuthored = prepareReportVisual({
  completion: failedCompletion,
  body: [
    { kind: "markdown", text: unavailableReason, visualEvidence: "unavailable" } as unknown as ReportBlock,
    { kind: "markdown", text: "복구 조건: 포트를 비우고 `pnpm dev`가 정상적으로 뜨면 다시 보고합니다." },
  ],
}).body ?? [];
const unavailableSurface = lowerReportSurface({
  ticketId: "T1", seq: 2, text: "개발 서버가 뜨지 않아 실패로 보고합니다.", evidence: null,
  body: [...completionBlocks(failedCompletion, true), ...failedAuthored], parts: undefined, picture: undefined,
});

const legacyPicture = { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }, { from: "executor", to: "person", label: "done" }] } as const;

/** The entry shape the console host serves, passed through the core's own stored-entry reader. */
const served = (id: string, seq: number, text: string, data: Record<string, unknown>) => ({
  id, at: AT + seq * 1_000, kind: "report", text,
  ...reportOf({ ticketId: "T1", state: "ready", seq, at: AT + seq * 1_000, ...data }),
});

const entries = [
  served("m-r1", 1, "Report: visual-first", { text: "완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다.", evidence: "pnpm bench\nmeasured-output-unique: before=12 after=24\n\nfull check log line", surface: visualSurface }),
  served("m-r2", 2, "Report: explicit unavailable", { state: "failed", text: "개발 서버가 뜨지 않아 실패로 보고합니다.", surface: unavailableSurface }),
  served("m-r3", 3, "Report: legacy", { text: "기존 형식의 보고입니다. 구조화된 본문 없이 요약과 그림과 근거를 그립니다.", evidence: "legacy evidence line", picture: legacyPicture }),
];


const ORDER_MARKERS = [
  "완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다",
  "처리량 비교",
  "before=12 req/s",
  "문제",
  "그래프는",
  "합성 측정값이며",
  "full check log line",
] as const;

function expectOrder(text: string, markers: readonly string[], where: string): void {
  const positions = markers.map((marker) => text.indexOf(marker));
  for (let index = 0; index < positions.length; index++) {
    assert.ok(positions[index]! >= 0, `${where}: ${markers[index]} is drawn`);
  }
  for (let index = 1; index < positions.length; index++) {
    assert.ok(positions[index - 1]! < positions[index]!, `${where}: ${markers[index - 1]} comes before ${markers[index]}`);
  }
}

/** Summary is the first surface child and the visual lead is its immediate next sibling, with no metadata between. */
async function expectLeadChildren(surface: Locator, where: string, summary: string, visualSelector: string): Promise<void> {
  const children = surface.locator(":scope > div");
  assert.ok((await children.count()) >= 2, `${where}: summary and a visual lead are drawn`);
  assert.match((await children.nth(0).textContent()) ?? "", new RegExp(summary), `${where}: the first content is the concise summary`);
  assert.equal(await children.nth(1).locator(visualSelector).count(), 1, `${where}: the visual lead immediately follows the summary`);
}

async function expectSurfaceOrder(surface: Locator, where: string): Promise<void> {
  await expectLeadChildren(surface, where, "완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다", ".report-picture[data-picture='chart']");
  const children = surface.locator(":scope > div");
  assert.equal(await children.nth(2).locator("[data-report-comparison]").count(), 1, `${where}: the comparison visualization follows before detailed progress`);
  expectOrder((await surface.textContent()) ?? "", ORDER_MARKERS, where);
}

const viewports: readonly { viewport: Viewport; name: string }[] = [
  { viewport: { width: 1440, height: 900 }, name: "1440" },
  { viewport: { width: 390, height: 844 }, name: "390" },
];

for (const { viewport, name } of viewports) {
  test(`${viewport.width} wide: a visual-first Report reads on the first screen and folds detail in Main, Ticket and its document`, async () => {
    const server = await startConsole({
      tickets: [{ ticketId: "T1", title: "Visual-first Report", status: "working", updatedAt: AT + 3_000 }],
      entries: { main: [{ id: "m.0", at: AT - 10_000, kind: "assistant", text: "Ticket T1으로 진행합니다." }, ...entries], T1: entries.map((entry, index) => ({ ...entry, id: `t-r${index + 1}` })) },
    });
    try {
      // 1. The standalone Report document: conclusion, visual evidence, findings and decision; detail folds by default.
      const report = await openConsole(browser, `${server.url}#/report/T1/1`, viewport);
      try {
        const page = report.page;
        await page.waitForSelector(".report-page .report-surface");
        const surface = page.locator(".report-page .report-surface");
        const root = page.locator(".report-page .report-body");
        const text = (await root.textContent()) ?? "";
        assert.match(text, /완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다/);
        assert.match(text, /그래프는/);
        assert.match(text, /결정: 첫 화면 규칙/);
        await expectSurfaceOrder(surface, "the standalone Report document");
        assert.equal(await page.locator(".report-page .report-picture[data-picture='chart']").count(), 1, "the lead chart is drawn");
        const comparison = page.locator(".report-page [data-report-comparison]");
        assert.equal(await comparison.count(), 1);
        assert.match((await comparison.textContent()) ?? "", /before=12 req\/s[\s\S]*after=24 req\/s/);

        await expectLook(page, viewport.width, "the visual-first report document");
        await shot(page, `visual-first-after-report-${name}`);

        const observation = page.locator(".report-page [data-report-observation]");
        assert.equal(await observation.count(), 1);
        const observationFold = observation.locator("details");
        assert.equal(await observationFold.evaluate((element) => (element as HTMLDetailsElement).open), false, "the raw observation starts folded");
        assert.match((await observation.textContent()) ?? "", /measured-output-unique: before=12 after=24/);
        await observation.locator("summary").click();
        assert.equal(await observationFold.evaluate((element) => (element as HTMLDetailsElement).open), true, "clicking the summary opens the raw observation");
        await observation.locator("summary").click();
        assert.equal(await observationFold.evaluate((element) => (element as HTMLDetailsElement).open), false, "a second click closes it");

        const command = page.locator(".report-page details[data-report-fold='command']").first();
        assert.equal(await command.evaluate((element) => (element as HTMLDetailsElement).open), false, "command output starts folded");
        await command.locator("summary").click();
        assert.equal(await command.evaluate((element) => (element as HTMLDetailsElement).open), true);
        assert.match((await command.textContent()) ?? "", /typecheck ok[\s\S]*lint ok/);

        const change = page.locator(".report-page details[data-report-fold='changed']");
        assert.equal(await change.evaluate((element) => (element as HTMLDetailsElement).open), false, "a long change starts folded");
        await change.locator("summary").click();
        assert.equal(await change.evaluate((element) => (element as HTMLDetailsElement).open), true);
        assert.match((await change.textContent()) ?? "", /visual line 10[\s\S]*src\/core-api\.ts/);

        const evidence = page.locator(".report-page .report-evidence");
        assert.equal(await evidence.count(), 1, "only non-observation evidence remains in the global fold");
        const evidenceText = (await evidence.textContent()) ?? "";
        assert.match(evidenceText, /full check log line/);
        assert.doesNotMatch(evidenceText, /measured-output-unique/, "observation raw is not duplicated in evidence");
        assert.equal(await evidence.evaluate((element) => (element as HTMLDetailsElement).open), false, "evidence starts folded");
        await evidence.locator("summary").click();
        assert.equal(await evidence.evaluate((element) => (element as HTMLDetailsElement).open), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, "no sideways overflow");
      } finally {
        await report.context.close();
      }

      // 2. The explicit unavailable failure Report draws an honest note and no fabricated picture.
      const unavailable = await openConsole(browser, `${server.url}#/report/T1/2`, viewport);
      try {
        const page = unavailable.page;
        const note = page.locator(".report-page [data-report-unavailable]");
        await note.waitFor();
        assert.match((await note.textContent()) ?? "", new RegExp(unavailableReason));
        assert.equal(await page.locator(".report-page .report-picture").count(), 0, "no picture is fabricated for unavailable evidence");
        assert.match((await page.locator(".report-page .report-body").textContent()) ?? "", /복구 조건/);
        await shot(page, `observation-${name}`);
        assert.equal(await page.locator(".report-page [data-report-observation]").count(), 1);
        assert.equal(await page.locator(".report-page .report-evidence").count(), 0);
        assert.equal(await page.locator(".report-evidence-source").textContent(), "작업자 제공 · 아래 보고에서 확인");
        assert.match((await page.locator(".report-verification").textContent()) ?? "", /확인되지 않음/);
        const unavailableSurface = page.locator(".report-page .report-surface");
        await expectLeadChildren(unavailableSurface, "the unavailable document", "개발 서버가 뜨지 않아 실패로 보고합니다", "[data-report-unavailable]");
        expectOrder((await unavailableSurface.textContent()) ?? "", ["개발 서버가 뜨지 않아 실패로 보고합니다", unavailableReason, "개발 서버가 시작하지 않았습니다", "개발 서버가 종료 코드 1로 끝났습니다", "복구 조건", "수정 후 재실행은 하지 않았습니다"], "the unavailable document");
        await expectLook(page, viewport.width, "the unavailable report document");
        await shot(page, `visual-first-after-unavailable-${name}`);
      } finally {
        await unavailable.context.close();
      }

      // 3. A legacy Report keeps its summary, picture and folded evidence; mixed history still renders.
      const legacy = await openConsole(browser, `${server.url}#/report/T1/3`, viewport);
      try {
        const page = legacy.page;
        await page.waitForSelector(".report-page .report-picture[data-picture='sequence'] svg");
        assert.match((await page.locator(".report-page .report-body").textContent()) ?? "", /기존 형식의 보고입니다/);
        assert.match((await page.locator(".report-page .report-evidence").textContent()) ?? "", /legacy evidence line/);
      } finally {
        await legacy.context.close();
      }

      // 4. The Ticket card draws the same surface inline next to the legacy Report.
      const ticket = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        const page = ticket.page;
        await page.waitForSelector(`${TICKET} .report-surface`);
        const ticketRoot = page.locator(TICKET);
        const ticketSurface = ticketRoot.locator(".row.report").filter({ hasText: "완료 보고의 첫 화면" }).locator(".report-surface").first();
        await expectSurfaceOrder(ticketSurface, "the Ticket card");
        assert.equal(await ticketRoot.locator(".report-picture[data-picture='chart']").count(), 1, "the Ticket card draws the lead chart");
        assert.equal(await ticketRoot.locator("[data-report-comparison]").count(), 1, "the Ticket card draws the comparison");
        assert.equal(await ticketRoot.locator("[data-report-unavailable]").count(), 1, "the Ticket card keeps the honest unavailable note");
        assert.match((await ticketRoot.textContent()) ?? "", /기존 형식의 보고입니다/, "the legacy Report still shows beside the new ones");
        await expectLook(page, viewport.width, "the Ticket card");
        await page.locator(`${TICKET} .conv-scroller`).evaluate((element) => { element.scrollTop = 0; });
        await shot(page, `visual-first-after-ticket-${name}`);
      } finally {
        await ticket.context.close();
      }

      // 5. Main's card shows the Report the Executor sent, with the same visual lead.
      const main = await openConsole(browser, `${server.url}#/main`, viewport, { storage: MAIN_IN_RIGHT });
      try {
        const page = main.page;
        if (viewport.width <= 720) await page.click(".drawer-right-toggle");
        await page.waitForSelector(".conv[data-view='main'] .report-group");
        const group = page.locator(".conv[data-view='main'] .report-group").first();
        if ((await group.locator(".report-item").count()) === 0) await group.locator(".report-group-head").click();
        await group.locator(".report-item").first().waitFor();
        const mainSurface = group.locator(".report-item").filter({ hasText: "완료 보고의 첫 화면" }).locator(".report-surface").first();
        await expectSurfaceOrder(mainSurface, "Main's Report card");
        assert.equal(await group.locator(".report-picture[data-picture='chart']").count(), 1, "Main's Report card draws the lead chart");
        assert.equal(await group.locator("[data-report-comparison]").count(), 1);
        await expectLook(page, viewport.width, "Main's Report card");
        await shot(page, `visual-first-after-main-${name}`);
      } finally {
        await main.context.close();
      }
    } finally {
      await server.close();
    }
  });
}
