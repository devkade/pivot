import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openTelemetry } from "@pivot/host";
import { DESKTOP, PHONE, launchBrowser, openConsole, startConsole } from "./page.ts";

test("Usage reads the host and recorded model metrics from both sidebar layouts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pivot-usage-"));
  const path = join(directory, "telemetry.sqlite");
  let telemetry = await openTelemetry(path);
  t.after(async () => {
    await telemetry.close();
    await rm(directory, { recursive: true, force: true });
  });
  const metrics = telemetry.context.metrics!;
  for (const role of ["main", "executor"]) {
    const labels = { provider: "sample", model: role === "main" ? "atlas" : "swift", role };
    const calls = role === "main" ? 3 : 8;
    for (let i = 0; i < calls; i++) {
      metrics.histogram("pi.ai.request.duration", { unit: "ms" }).record(1200, labels);
      for (const [kind, tokens] of Object.entries({ input: 2400, output: 780, cache_read: 18000, cache_write: 0 })) {
        metrics.counter("pi.ai.tokens", { unit: "token" }).add(tokens, { ...labels, kind });
      }
      if (role === "main") metrics.counter("pi.ai.cost", { unit: "USD" }).add(0.042, labels);
    }
  }
  // flush() skips the current ten-second interval. Close the writer so the first page read sees all three calls.
  await telemetry.close();
  telemetry = await openTelemetry(path);
  const server = await startConsole({ tickets: [], entries: { main: [] }, usage: telemetry.usage });
  t.after(() => server.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    try {
      if (name === "phone") await page.click(".tabbar .drawer-left-toggle");
      assert.equal(await page.locator(".brandrow").first().evaluate(el => el.scrollWidth <= el.clientWidth), true);
      await page.getByRole("button", { name: "사용량", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "사용량" });
      await dialog.getByText("Pivot 호스트 프로세스").waitFor();
      assert.match((await dialog.textContent()) ?? "", /GiB/);
      await dialog.getByText("AI 모델").click();
      await dialog.getByText("$0.1260").waitFor();
      assert.equal(await dialog.locator("section").count(), 2);
      await dialog.getByLabel("역할").selectOption("executor");
      await dialog.getByLabel("기간").selectOption("30");
      await dialog.getByText("19,200").waitFor();
      assert.deepEqual(await dialog.locator("dd").allTextContents(), ["8", "19,200", "6,240", "144,000", "0", "—"]);
      assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    } finally {
      await context.close();
    }
  }
});
