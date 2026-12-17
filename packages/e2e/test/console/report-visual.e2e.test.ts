// Section Reports in the built page against the real host: a Report's sections draw their title, summary and visuals in
// the writer's order with proof folded, long changes and command output fold by default, the evidence fold stays last,
// an explicit unavailable note draws no picture, and a completion surface stored before sections still draws.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Locator, Page } from "playwright-core";
import { reportOf } from "@pivot/core";
import { checkReportBody, lowerReportSurface } from "@pivot/core/testing";
import { SURFACE_CATALOGS } from "@pivot/extension-api";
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

const chart = {
  type: "chart", variant: "bar", title: "처리량 비교", xLabel: "빌드", yLabel: "req/s",
  categories: ["이전", "이후"],
  series: [{ name: "queue", values: [12, 24] }],
} as const;

const longLines = Array.from({ length: 10 }, (_, index) => `+ visual line ${index + 1}`);

const sections = checkReportBody([
  {
    title: "결론과 근거",
    summary: "그래프는 처리량이 **두 배**가 되었음을 보여 주고, 그 아래 한 줄이 읽는 법을 적습니다.",
    visuals: [
      { kind: "picture", picture: chart },
      { kind: "markdown", text: "그래프는 **두 배**가 된 처리량을 보여 줍니다." },
    ],
    proof: { kind: "commands", items: [{ command: "pnpm run check:static", output: ["typecheck ok", "lint ok", "measured-output-unique"] }] },
  },
  {
    title: "바뀐 것",
    summary: "다섯 파일의 열 줄이 바뀌어서 이 변경 블록은 접힌 채로 시작합니다.",
    visuals: [{ kind: "changed", lines: longLines, files: ["src/report-surface.ts", "src/report-visual.ts", "src/report-blocks.tsx", "src/tools.ts", "src/core-api.ts"] }],
  },
  {
    title: "남은 판단",
    summary: "결정: 첫 화면 규칙을 제출 계약에 넣습니다. 합성 측정값이며 실제 운영 트래픽은 재지 않았습니다.",
  },
]);
const visualSurface = lowerReportSurface({
  ticketId: "T1", seq: 1, text: "완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다.\nchecks: pass",
  evidence: "measured-output-unique: before=12 after=24\n\nfull check log line",
  body: sections, parts: undefined, picture: undefined,
});

const unavailableReason = "실패가 화면이 그려지기 전에 났고 브라우저를 실행할 수 없어 캡처할 시각 자료가 없습니다.";
const failedSections = checkReportBody([
  {
    title: "실패와 복구",
    summary: "개발 서버가 화면을 그리기 전에 종료 코드 1로 끝났고, 포트를 비우면 다시 실행합니다.",
    visuals: [{ kind: "markdown", text: unavailableReason, visualEvidence: "unavailable" }],
  },
  { title: "복구 조건", summary: "포트를 비우고 `pnpm dev`가 정상적으로 뜨면 다시 보고합니다." },
]);
const unavailableSurface = lowerReportSurface({
  ticketId: "T1", seq: 2, text: "개발 서버가 뜨지 않아 실패로 보고합니다.", evidence: "pnpm dev\nEADDRINUSE: port 5173",
  body: failedSections, parts: undefined, picture: undefined,
});

const legacyPicture = { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }, { from: "executor", to: "person", label: "done" }] } as const;

// A completion surface stored before sections existed: the core's BeforeAfter and Observation components keep drawing.
const storedCompletionSurface = {
  messages: [
    { version: "1.0", createSurface: { surfaceId: "report:T1:4", catalogId: SURFACE_CATALOGS.report } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId: "report:T1:4",
        components: [
          { id: "root", component: "Report", children: ["lead", "block-0", "block-1", "block-2", "evidence"] },
          { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
          { id: "block-0", component: "BeforeAfter", beforeLabel: { "@path": "/content/blocks/0/comparison/beforeLabel" }, before: { "@path": "/content/blocks/0/comparison/before" }, afterLabel: { "@path": "/content/blocks/0/comparison/afterLabel" }, after: { "@path": "/content/blocks/0/comparison/after" } },
          { id: "block-1", component: "Observation", claim: { "@path": "/content/blocks/1/observation/claim" }, raw: { "@path": "/content/blocks/1/observation/raw" } },
          { id: "block-2", component: "Prose", text: { "@path": "/content/blocks/2/text" } },
          { id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } },
        ],
      },
    },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId: "report:T1:4",
        path: "/",
        value: {
          content: {
            lead: "기존에 저장된 완료 보고입니다.",
            blocks: [
              { kind: "markdown", text: "**기존**\n\n```text\nbefore=12 req/s\n```\n\n**적용 후 · 실측**\n\n```text\nafter=24 req/s\n```", comparison: { beforeLabel: "기존", before: "before=12 req/s", afterLabel: "적용 후 · 실측", after: "after=24 req/s" } },
              { kind: "markdown", text: "**측정값이 두 배가 되었습니다.**\n\n```text\npnpm bench\nmeasured-output-unique: before=12 after=24\n```", observation: { claim: "측정값이 두 배가 되었습니다.", raw: "pnpm bench\nmeasured-output-unique: before=12 after=24" } },
              { kind: "markdown", text: "**검증 범위** · 실제 운영 트래픽은 재지 않았습니다." },
            ],
            evidence: "stored full check log line",
          },
        },
      },
    },
  ],
};

/** The entry shape the console host serves, passed through the core's own stored-entry reader. */
const served = (id: string, seq: number, text: string, data: Record<string, unknown>) => ({
  id, at: AT + seq * 1_000, kind: "report", text,
  ...reportOf({ ticketId: "T1", state: "ready", seq, at: AT + seq * 1_000, ...data }),
});

const entries = [
  served("m-r1", 1, "Report: sections", { text: "완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다.", evidence: "measured-output-unique: before=12 after=24\n\nfull check log line", surface: visualSurface }),
  served("m-r2", 2, "Report: explicit unavailable", { state: "failed", text: "개발 서버가 뜨지 않아 실패로 보고합니다.", evidence: "pnpm dev\nEADDRINUSE: port 5173", surface: unavailableSurface }),
  served("m-r3", 3, "Report: legacy", { text: "기존 형식의 보고입니다. 구조화된 본문 없이 요약과 그림과 근거를 그립니다.", evidence: "legacy evidence line", picture: legacyPicture }),
  served("m-r4", 4, "Report: stored completion", { text: "기존에 저장된 완료 보고입니다.", evidence: "stored full check log line", surface: storedCompletionSurface }),
];


const ORDER_MARKERS = [
  "완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다",
  "결론과 근거",
  "그래프는 처리량이 두 배가 되었음을 보여 주고",
  "그래프는 두 배가 된 처리량을",
  "바뀐 것",
  "남은 판단",
  "measured-output-unique: before=12 after=24",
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

async function expectSurfaceOrder(surface: Locator, where: string): Promise<void> {
  const children = surface.locator(":scope > div");
  assert.ok((await children.count()) >= 2, `${where}: summary and the first section are drawn`);
  assert.match((await children.nth(0).textContent()) ?? "", /완료 보고의 첫 화면에 결론·근거·판단을 보이도록 바꿨습니다/, `${where}: the first content is the concise summary`);
  assert.equal(await children.nth(1).locator(".report-section").count(), 1, `${where}: the first section follows the summary directly`);
  expectOrder((await surface.textContent()) ?? "", ORDER_MARKERS, where);
}

const viewports: readonly { viewport: Viewport; name: string }[] = [
  { viewport: { width: 1440, height: 900 }, name: "1440" },
  { viewport: { width: 390, height: 844 }, name: "390" },
];

for (const { viewport, name } of viewports) {
  test(`${viewport.width} wide: a section Report reads on the first screen and folds detail in Main, Ticket and its document`, async () => {
    const server = await startConsole({
      tickets: [{ ticketId: "T1", title: "Section Report", status: "working", updatedAt: AT + 3_000 }],
      entries: { main: [{ id: "m.0", at: AT - 10_000, kind: "assistant", text: "Ticket T1으로 진행합니다." }, ...entries], T1: entries.map((entry, index) => ({ ...entry, id: `t-r${index + 1}` })) },
    });
    try {
      // 1. The standalone Report document: sections in order with folded proof, changes and commands.
      const report = await openConsole(browser, `${server.url}#/report/T1/1`, viewport);
      try {
        const page = report.page;
        await page.waitForSelector(".report-page .report-surface");
        const surface = page.locator(".report-page .report-surface");
        await expectSurfaceOrder(surface, "the standalone Report document");
        assert.equal(await page.locator(".report-page .report-section").count(), 3, "one numbered section per body section");
        assert.equal(await page.locator(".report-page .report-picture[data-picture='chart']").count(), 1, "the chart picture is drawn");
        assert.match((await page.locator(".report-page .report-section").first().textContent()) ?? "", /결론과 근거[\s\S]*그래프는 처리량이[\s\S]*그래프는 두 배가 된 처리량을/);

        await expectLook(page, viewport.width, "the section report document");
        await shot(page, `report-section-after-report-${name}`);

        const proof = page.locator(".report-page details[data-report-fold='proof']").first();
        assert.equal(await page.locator(".report-page details[data-report-fold='proof']").count(), 1, "the proof fold is drawn for the section that carries one");
        assert.equal(await proof.evaluate((element) => (element as HTMLDetailsElement).open), false, "the section's proof starts folded");
        await proof.locator(":scope > summary").click();
        assert.equal(await proof.evaluate((element) => (element as HTMLDetailsElement).open), true, "opening the proof reveals its commands");
        const command = proof.locator("details[data-report-fold='command']").first();
        assert.equal(await command.evaluate((element) => (element as HTMLDetailsElement).open), false, "command output starts folded");
        await command.locator(":scope > summary").click();
        assert.equal(await command.evaluate((element) => (element as HTMLDetailsElement).open), true);
        assert.match((await command.textContent()) ?? "", /typecheck ok[\s\S]*lint ok/);

        const change = page.locator(".report-page details[data-report-fold='changed']");
        assert.equal(await change.evaluate((element) => (element as HTMLDetailsElement).open), false, "a long change starts folded");
        await change.locator("summary").click();
        assert.equal(await change.evaluate((element) => (element as HTMLDetailsElement).open), true);
        assert.match((await change.textContent()) ?? "", /visual line 10[\s\S]*src\/core-api\.ts/);

        const evidence = page.locator(".report-page .report-evidence");
        assert.equal(await evidence.count(), 1, "the writer's evidence folds last");
        const evidenceText = (await evidence.textContent()) ?? "";
        assert.match(evidenceText, /full check log line/);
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
        const unavailableSurface = page.locator(".report-page .report-surface");
        expectOrder((await unavailableSurface.textContent()) ?? "", ["개발 서버가 뜨지 않아 실패로 보고합니다", unavailableReason, "복구 조건", "포트를 비우고"], "the unavailable document");
        await expectLook(page, viewport.width, "the unavailable report document");
        await shot(page, `report-section-after-unavailable-${name}`);
      } finally {
        await unavailable.context.close();
      }

      // 3. A legacy Report keeps its summary, picture and folded evidence.
      const legacy = await openConsole(browser, `${server.url}#/report/T1/3`, viewport);
      try {
        const page = legacy.page;
        await page.waitForSelector(".report-page .report-picture[data-picture='sequence'] svg");
        assert.match((await page.locator(".report-page .report-body").textContent()) ?? "", /기존 형식의 보고입니다/);
        assert.match((await page.locator(".report-page .report-evidence").textContent()) ?? "", /legacy evidence line/);
      } finally {
        await legacy.context.close();
      }

      // 4. A completion surface stored before sections still draws its comparison and observation folds.
      const stored = await openConsole(browser, `${server.url}#/report/T1/4`, viewport);
      try {
        const page = stored.page;
        await page.waitForSelector(".report-page .report-surface");
        const comparison = page.locator(".report-page [data-report-comparison]");
        assert.equal(await comparison.count(), 1, "the stored comparison draws");
        assert.match((await comparison.textContent()) ?? "", /before=12 req\/s[\s\S]*after=24 req\/s/);
        const observation = page.locator(".report-page [data-report-observation]");
        assert.equal(await observation.count(), 1, "the stored observation draws");
        assert.match((await observation.textContent()) ?? "", /측정값이 두 배가 되었습니다/);
        const fold = observation.locator("details");
        assert.equal(await fold.evaluate((element) => (element as HTMLDetailsElement).open), false, "the raw observation starts folded");
        assert.match((await page.locator(".report-page .report-body").textContent()) ?? "", /검증 범위/);
        assert.doesNotMatch((await page.locator(".report-page .report-surface").textContent()) ?? "", /구조화된 부분을 표시할 수 없습니다/, "the stored surface reads, it does not fall back");
        await expectLook(page, viewport.width, "the stored completion document");
        await shot(page, `report-stored-completion-${name}`);
      } finally {
        await stored.context.close();
      }

      // 5. The Ticket card draws the same surface beside the legacy and stored Reports.
      const ticket = await openConsole(browser, `${server.url}#/ticket/T1`, viewport);
      try {
        const page = ticket.page;
        await page.waitForSelector(`${TICKET} .report-surface`);
        const ticketRoot = page.locator(TICKET);
        const ticketSurface = ticketRoot.locator(".row.report").filter({ hasText: "완료 보고의 첫 화면" }).locator(".report-surface").first();
        await expectSurfaceOrder(ticketSurface, "the Ticket card");
        assert.equal(await ticketRoot.locator(".report-picture[data-picture='chart']").count(), 1, "the Ticket card draws the chart");
        assert.equal(await ticketRoot.locator("[data-report-comparison]").count(), 1, "the Ticket card draws the stored comparison");
        assert.equal(await ticketRoot.locator("[data-report-unavailable]").count(), 1, "the Ticket card keeps the honest unavailable note");
        assert.match((await ticketRoot.textContent()) ?? "", /기존 형식의 보고입니다/, "the legacy Report still shows beside the new ones");
        await expectLook(page, viewport.width, "the Ticket card");
        await page.locator(`${TICKET} .conv-scroller`).evaluate((element) => { element.scrollTop = 0; });
        await shot(page, `report-section-after-ticket-${name}`);
      } finally {
        await ticket.context.close();
      }

      // 6. Main's card shows the Report the Executor sent, with the same sections.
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
        assert.equal(await group.locator(".report-picture[data-picture='chart']").count(), 1, "Main's Report card draws the chart");
        await expectLook(page, viewport.width, "Main's Report card");
        await shot(page, `report-section-after-main-${name}`);
      } finally {
        await main.context.close();
      }
    } finally {
      await server.close();
    }
  });
}
