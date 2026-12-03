// Compacting Main from the console: the usage line's Compact asks once, naming the conversation, its size and what it
// costs; Cancel takes the question back; the second press reaches the core's compact once with the words typed, and
// the line then says the tokens before and after and how long it took.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { DESKTOP, launchBrowser, openConsole, startConsole, type ConsoleServer, type FakeEntry } from "./page.ts";

const answer: FakeEntry = {
  id: "a1",
  at: 2_000_000,
  kind: "assistant",
  text: "answer",
  model: "test/model",
  thinkingLevel: "low",
  usage: { input: 1200, output: 300, cacheRead: 823_000, cacheWrite: 0, totalTokens: 824_500, cost: 0.19 },
};

let server: ConsoleServer;
let browser: Browser;
before(async () => {
  server = await startConsole({ tickets: [], entries: { main: [{ id: "u1", at: 1_000_000, kind: "user", text: "how much?" }, answer] } });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

test("Main compacts from its usage line after one question that names it, its size and the cost", async () => {
  const { context, page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
  try {
    const line = ".usage:visible";
    await page.click(`${line} .compact-open`);
    await page.waitForSelector(`${line} .compact-question >> text=Main 대화(약 823,000 토큰)를 지금 압축할까요?`);
    assert.match((await page.textContent(`${line} .compact-cost`)) ?? "", /모델 없이/, "Main's cost note says its summary makes no model call");
    await page.click(`${line} .compact-cancel`);
    assert.deepEqual(server.compacted, [], "Cancel compacts nothing");
    assert.equal(await page.locator(`${line} .compact-ask`).count(), 0);

    await page.click(`${line} .compact-open`);
    await page.fill(`${line} .compact-instructions`, "keep the invoice range");
    await page.click(`${line} .compact-confirm`);
    await page.waitForSelector(".status-line >> text=압축했습니다: 823,000 토큰 → 82,300 토큰, 2.5초");
    assert.equal(server.compacted.length, 1, "one request");
    assert.deepEqual({ ...(server.compacted[0] as object), requestId: "id" }, { conversation: "main", requestId: "id", instructions: "keep the invoice range" });
  } finally {
    await context.close();
  }
});
