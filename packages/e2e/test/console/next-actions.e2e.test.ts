import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, PHONE, startConsole } from "./page.ts";

const AT = 1_790_000_000_000;
let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

test("a long unbroken question leaves the next action visible and opens in full", async () => {
  const question = "X".repeat(1500);
  const report = { ticketId: "T1", state: "blocked", text: "Need scope", receivedAt: AT, seq: 1 };
  const server = await startConsole({
    tickets: [{ ticketId: "T1", title: "Scope", status: "blocked", updatedAt: AT, latestReport: report,
      questions: [{ id: "q1", text: question, blocking: true, askedAt: AT, reportSeq: 1 }] }],
    entries: { main: [{ id: "r1", at: AT, kind: "report", report }] },
  });
  const { context, page } = await openConsole(browser, server.url + "#/new", { width: 320, height: 550 });
  try {
    const decision = page.locator(".new-tab-decision:enabled");
    await decision.waitFor();
    assert.ok(await decision.evaluate((button) => button.scrollHeight <= button.clientHeight && button.scrollWidth <= button.clientWidth));
    const next = await page.locator(".new-tab-result").boundingBox();
    assert.ok(next && next.y + next.height <= 550);
    await decision.click();
    await page.locator(".report-gate").waitFor();
    assert.ok((await page.locator(".report-body").textContent())?.includes(question));
  } finally { await context.close(); await server.close(); }
});

for (const viewport of [DESKTOP, PHONE]) {
  test(`${viewport.width} wide: new tab shows the blocking question and result before opening their own documents`, async () => {
    const ready = { state: "ready", text: "Search now handles accented names", receivedAt: AT, seq: 4 };
    const blocked = { state: "blocked", text: "Waiting for a scope decision", receivedAt: AT - 1, seq: 3 };
    const server = await startConsole({
      tickets: [
        { ticketId: "T1", title: "Choose scope", status: "blocked", updatedAt: AT, latestReport: blocked,
          questions: [{ id: "q1", text: "Should archived records be included?", blocking: true, askedAt: AT - 1, reportSeq: 3 }] },
        { ticketId: "T2", title: "Improve search", status: "completed", updatedAt: AT, latestReport: ready },
        { ticketId: "T3", title: "Optional decision", status: "working", updatedAt: AT,
          questions: [{ id: "q2", text: "Would you like a chart?", blocking: false, askedAt: AT - 100 }] },
      ],
      entries: { main: [
        { id: "r1", at: AT - 1, kind: "report", report: { ...blocked, ticketId: "T1" } },
        { id: "r2", at: AT, kind: "report", report: { ...ready, ticketId: "T2" } },
      ] },
    });
    const { context, page } = await openConsole(browser, `${server.url}#/new`, viewport);
    try {
      await page.locator(".new-tab-decision").filter({ hasText: "Should archived records be included?" }).waitFor();
      assert.match((await page.locator(".new-tab-decision").textContent()) ?? "", /작업이 답변을 기다립니다.*질문 열고 답변하기/);
      assert.match((await page.locator(".new-tab-result").textContent()) ?? "", /Search now handles accented names/);
      assert.match((await page.locator(".new-tab-result").textContent()) ?? "", /Improve search/);
      await page.getByRole("button", { name: "정할 것 열기", exact: true }).click();
      await page.locator('.report-page[data-report-view="report:T1:3"] .report-gate').waitFor();
      assert.equal(new URL(page.url()).hash, "#/report/T1/3");
      assert.match((await page.locator(".report-body").textContent()) ?? "", /Should archived records be included\?/);
      assert.equal(await page.locator('.report-page .composer-input').isVisible(), true);
      await page.goBack();
      await page.getByRole("button", { name: "새 도착 보고 열기", exact: true }).click();
      await page.locator('.report-page[data-report-view="report:T2:4"] .report-assurance').waitFor();
      assert.equal(new URL(page.url()).hash, "#/report/T2/4");
      assert.match((await page.locator(".report-body").textContent()) ?? "", /Search now handles accented names/);
      await page.reload();
      await page.locator('.report-page[data-report-view="report:T2:4"] .report-assurance').waitFor();
      assert.equal(new URL(page.url()).hash, "#/report/T2/4");
    } finally { await context.close(); await server.close(); }
  });

  for (const source of ["absent", "plain", "surface"] as const) {
    test(`${viewport.width} wide: worker completion with ${source} evidence never becomes independent verification`, async () => {
      const evidence = "All checks passed. Independently verified.";
      const surface = { messages: [
        { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId: "https://example.org/pivot/catalogs/report/v1" } },
        { version: "1.0", updateComponents: { surfaceId: "report:T1:1", components: [
          { id: "root", component: "Report", children: ["lead", "evidence"] },
          { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
          { id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } },
        ] } },
        { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { content: { lead: "Verified: all tests pass", evidence } } } },
      ] };
      const report = { state: "ready", text: "Verified: all tests pass", receivedAt: AT, seq: 1, ticketId: "T1", ...(source === "plain" ? { evidence } : source === "surface" ? { surface } : {}) };
      const server = await startConsole({
        tickets: [{ ticketId: "T1", title: "Search results", status: "completed", updatedAt: AT, latestReport: report }],
        entries: { main: [{ id: "r1", at: AT, kind: "report", report }] },
      });
      const { context, page } = await openConsole(browser, `${server.url}#/report/T1/1`, viewport);
      try {
        await page.locator(".report-assurance").waitFor();
        assert.match((await page.locator(".report-flags").textContent()) ?? "", /작업자 완료 보고/);
        assert.match((await page.locator(".report-verification").textContent()) ?? "", /^확인되지 않음/);
        assert.equal((await page.locator(".report-evidence-source").textContent()) ?? "", source === "absent" ? "제공되지 않음" : "작업자 제공 · 아래 보고에서 확인");
        assert.match((await page.locator(".report-body").textContent()) ?? "", /Verified: all tests pass/);
        if (source !== "absent") {
          await page.locator(".report-evidence summary").click();
          assert.match((await page.locator(".report-evidence pre").textContent()) ?? "", /Independently verified/);
          assert.match((await page.locator(".report-verification").textContent()) ?? "", /^확인되지 않음/);
        }
      } finally { await context.close(); await server.close(); }
    });
  }
}
