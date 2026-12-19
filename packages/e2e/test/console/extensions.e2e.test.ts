import assert from "node:assert/strict";
import { test } from "node:test";
import { DESKTOP, PHONE, launchBrowser, openConsole, startConsole } from "./page.ts";

const notifications = { id: "notifications", builtin: true, enabled: true, scopes: [], package: "@pivot/extension-notify", setup: "notifications" };

test("a failed device registration stays unconfirmed on reopen until retry succeeds", async () => {
  const server = await startConsole({ tickets: [], entries: { main: [] } });
  const browser = await launchBrowser();
  try {
    const { page } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
    await page.route("**/api/entries", route => route.fulfill({ json: { items: [notifications] } }));
    let attempts = 0;
    await page.route("**/webhooks/notifications/devices*", route => {
      if (route.request().method() === "GET") return route.fulfill({ json: { publicKey: "AQ==" } });
      if (route.request().url().endsWith("?check=1")) {
        assert.equal(route.request().postDataJSON().subscription.endpoint, "https://example.invalid/push");
        return route.fulfill({ json: { registered: attempts === 2 } });
      }
      return route.fulfill({ status: ++attempts === 1 ? 503 : 200 });
    });
    await page.evaluate(() => {
      let subscribed = false;
      const subscription = { endpoint: "https://example.invalid/push", options: { applicationServerKey: new Uint8Array([1]).buffer } };
      const worker = { pushManager: {
        getSubscription: async () => subscribed ? subscription : null,
        subscribe: async () => { subscribed = true; return subscription; },
      } };
      Object.defineProperty(Notification, "requestPermission", { value: async () => "granted" });
      Object.defineProperty(navigator, "serviceWorker", { value: { register: async () => worker, ready: Promise.resolve(worker), getRegistration: async () => worker } });
    });
    await page.getByRole("button", { name: "설정", exact: true }).click();
    const section = page.getByRole("group", { name: "기기 알림" });
    const register = section.getByRole("button", { name: "이 기기 등록" });
    const reopen = async () => {
      await section.getByLabel("브라우저 푸시").uncheck();
      await section.getByLabel("브라우저 푸시").check();
    };
    await register.click();
    await section.getByText(/저장할 수 없습니다/).waitFor();
    await reopen();
    await section.getByText(/등록을 확인할 수 없습니다/).waitFor();
    assert.equal(await section.getByText("등록 해제").count(), 0);
    await register.click();
    await section.getByText("이 기기로 알림을 받습니다.").waitFor();
    await reopen();
    await section.getByText("등록 해제").waitFor();
    assert.equal(attempts, 2);
  } finally {
    await browser.close();
    await server.close();
  }
});

test("two notification editors preserve independently saved preferences", async () => {
  const server = await startConsole({ tickets: [], entries: { main: [] } });
  const browser = await launchBrowser();
  try {
    const { page, context } = await openConsole(browser, `${server.url}#/main`, DESKTOP);
    const other = await context.newPage();
    await other.goto(`${server.url}#/main`);
    const preferences = { question: true, scheduled: false };
    const patches: unknown[] = [];
    await context.route("**/api/entries", route => route.fulfill({ json: { items: [{ ...notifications, preferences }] } }));
    await context.route("**/api/entries/notifications", route => {
      const patch = route.request().postDataJSON().preferences;
      patches.push(patch);
      Object.assign(preferences, patch);
      return route.fulfill({ json: { entry: { ...notifications, preferences }, applied: "restart" } });
    });
    for (const tab of [page, other]) {
      await tab.getByRole("button", { name: "설정", exact: true }).click();
      assert.ok(await tab.getByLabel("새 질문", { exact: true }).isChecked());
    }
    await other.getByLabel("호스트 Mac").check();
    await other.getByLabel("호스트 Mac").uncheck();
    for (const [tab, label] of [[page, "새 질문"], [other, "예약 실행"]] as const) {
      await tab.getByLabel(label, { exact: true }).click();
      await tab.getByRole("group", { name: "기기 알림" }).getByText("설정 저장").click();
      await tab.locator(".ext-note").waitFor();
    }
    assert.deepEqual(preferences, { question: false, scheduled: true });
    assert.deepEqual(patches, [{ question: false }, { scheduled: true }]);
  } finally {
    await browser.close();
    await server.close();
  }
});

for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`Extensions at ${name} width: setup guidance, channel selection, refusal and saved activation`, async () => {
    const server = await startConsole({ tickets: [], entries: { main: [] } });
    const browser = await launchBrowser();
    const { context, page } = await openConsole(browser, `${server.url}#/main`, viewport);
    const sent: unknown[] = [];
    const missing = { builtin: true, enabled: false, scopes: [] };
    const schedule = { ...missing, id: "schedule", package: "@pivot/extension-schedule" };
    let saved = false;
    try {
      await page.route(/\/api\/entries$/, (route) => route.fulfill({ json: { items: [
        { ...notifications, preferences: {} },
        { ...missing, id: "messenger", package: "@pivot/extension-messenger", setup: "messenger" },
        { ...missing, id: "watchdog", package: "@pivot/extension-watchdog", setup: "notify", channels: [] },
        saved ? { ...schedule, enabled: true } : { ...schedule, setup: "notify", channels: ["chat", "office"] },
      ] } }));
      await page.route(/\/api\/entries\/schedule$/, (route) => {
        sent.push(route.request().postDataJSON());
        if (sent.length === 1) return route.fulfill({ status: 400, json: { error: { code: "invalid_input", message: "select an enabled messenger channel" } } });
        saved = true;
        return route.fulfill({ json: { entry: { ...schedule, enabled: true }, applied: "restart" } });
      });
      if (name === "phone") await page.click(".tabbar .drawer-left-toggle");
      await page.getByRole("button", { name: "설정", exact: true }).click();
      const section = page.locator('[aria-labelledby="settings-extensions"]');
      const toggle = section.getByLabel("schedule 켜기");
      await toggle.waitFor();
      assert.ok(await section.getByLabel("messenger 켜기").isDisabled());
      assert.ok(await section.getByLabel("watchdog 켜기").isDisabled());
      assert.match((await section.textContent()) ?? "", /setup messenger/);
      assert.ok(await toggle.isDisabled());
      await section.getByLabel("schedule 알림 대상").selectOption("office");
      await toggle.click();
      await section.locator(".ext-error").waitFor();
      assert.equal(await section.getByRole("alert").count(), 0);
      assert.equal(await toggle.isChecked(), false);
      await toggle.click();
      await section.locator(".ext-note").waitFor();
      await page.getByRole("status").filter({ hasText: "다음 시작 시" }).waitFor();
      assert.equal(await page.getByRole("status").count(), 1);
      assert.match((await section.textContent()) ?? "", /다음 시작 시/);
      assert.equal(await toggle.isChecked(), true);
      assert.deepEqual(sent, Array(2).fill({ enabled: true, notify: "office" }));
      assert.ok(await section.getByLabel("브라우저 푸시").isChecked());
      assert.equal(await section.getByLabel("호스트 Mac").isChecked(), false);
      assert.equal(await section.getByLabel("메모리 경고").isChecked(), false);
      const save = section.getByRole("button", { name: "설정 저장", exact: true });
      assert.ok(await save.isDisabled());
      await section.getByLabel("방해 금지 시간").check();
      await section.getByLabel("방해 금지 시작").fill("21:00");
      await section.getByLabel("방해 금지 종료").fill("21:00");
      assert.ok(await save.isDisabled());
      await section.getByLabel("방해 금지 종료").fill("08:00");
      assert.ok(await save.isEnabled());
      await section.getByLabel("메모리 경고").check();
      assert.equal(await section.getByLabel("메모리 기준 (%)").inputValue(), "90");
      await section.getByLabel("메모리 기준 (%)").fill("101");
      assert.ok(await save.isDisabled());
      await section.getByLabel("메모리 경고").uncheck();
      assert.ok(await save.isEnabled());
      await page.evaluate(() => Object.defineProperty(Notification, "requestPermission", { value: async () => "denied" }));
      await section.getByRole("button", { name: "이 기기 등록" }).click();
      await section.getByText(/사이트 설정에서 알림/).waitFor();
      assert.ok(await section.evaluate((node) => node.scrollWidth <= node.clientWidth));
    } finally {
      await context.close();
      await browser.close();
      await server.close();
    }
  });
}
