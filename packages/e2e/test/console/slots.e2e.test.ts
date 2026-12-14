import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { launchBrowser, openConsole, startConsole } from "./page.ts";

// Build a reviewed sample in an isolated tree. There is no test switch in the shipped registry.
async function sample(root: string, source: string) {
  const dir = join(root, "packages/console");
  for (const file of ["src", "public", "index.html", "vite.config.ts", "dev-proxy.ts", "package.json"]) {
    await cp(join(source, file), join(dir, file), { recursive: true });
  }
  const web = join(root, "extensions/sync/web");
  await mkdir(web, { recursive: true });
  await writeFile(join(web, "unlisted.ts"), `throw Error("unlisted module executed")`);
  await writeFile(join(web, "status.ts"), `
    export function mount(node, { snapshot, signal, subscribe, request }) {
      if (!Object.isFrozen(snapshot.intents)) throw Error("mutable");
      const button = document.createElement("button");
      button.textContent = snapshot.summary;
      node.append(button);
      const log = event => document.body.dataset.events = (document.body.dataset.events || "") + event;
      log("M");
      signal.addEventListener("abort", () => log("A"));
      button.onclick = async () => {
        if (await request("unissued")) throw Error("unexpected intent");
        if (await request("refresh")) button.dataset.accepted = "true";
      };
      subscribe(panel => {
        if (panel.summary === "broken") throw Error("sample failed");
        button.textContent = panel.summary;
      });
      return () => log("D");
    }`);
  await writeFile(join(dir, "src/parts/web.ts"), `
    import { mount } from "../../../../extensions/sync/web/status.ts";
    export const reviewed = [{package: "@pivot/extension-sync", version: "slot/1", slot: "status", key: "progress", mount}];`);
  const vite = createRequire(join(source, "package.json")).resolve("vite/package.json");
  await promisify(execFile)(process.execPath, [resolve(vite, "../bin/vite.js"), "build", dir]);
  const dist = join(dir, "dist");
  const app = await readFile(join(dist, "app.js"));
  assert.ok(!app.includes("unlisted module executed"));
  return { dist, digest: createHash("sha256").update(app).digest("base64url") };
}

test("reviewed slots track the serving page, isolate a failed subscription and dispose before remount", async t => {
  const source = resolve(import.meta.dirname, "../../../console");
  const root = await mkdtemp(join(source, ".dist-next-slots-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { dist, digest } = await sample(root, source);
  const server = await startConsole({ tickets: [], entries: { main: [] } }, dist);
  t.after(() => server.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const { page, context } = await openConsole(browser, `${server.url}#/main`, { width, height: width === 390 ? 844 : 900 });
    let summary = "동기화 완료 · 12개 항목";
    let enabled = true;
    let peer = false;
    let active = digest;
    const reads = new Set<string>();
    const writes: unknown[] = [];
    const row = (id: string, version = "slot/1", tag = active) => ({
      id, package: "@pivot/extension-sync", enabled: id !== "disabled", scopes: [], builtin: false,
      web: { digest: tag, slots: [{ entry: id, version, slot: "status", key: "progress", panelKey: "sync" }] },
    });
    const other = () => ({ id: "peer", package: "@pivot/extension-peer", enabled: peer, scopes: [], builtin: false });
    await page.route("**/api/models", route => route.fulfill({ json: { roles: [] } }));
    await page.route("**/api/agents?*", route => route.fulfill({ json: { catalogue: { items: [] } } }));
    await page.route(/\/api\/entries$/, route => route.fulfill({ json: { items: [
      { ...row("sync"), enabled }, other(), row("disabled"), row("old", "slot/2"), row("stale", "slot/1", "previous"),
      { ...row("external"), package: "@external/sync" }, { ...row("wrong"), id: "wrong-owner" },
    ] } }));
    await page.route(/\/api\/entries\/(sync|peer)$/, route => {
      const sync = route.request().url().endsWith("/sync");
      if (sync) enabled = !enabled;
      else peer = !peer;
      return route.fulfill({ json: { entry: sync ? { ...row("sync"), enabled } : other(), applied: "unchanged" } });
    });
    await page.route(/\/api\/extensions\//, route => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() === "POST") {
        writes.push({ path, body: route.request().postDataJSON() });
        return route.fulfill({ json: { status: path.endsWith("/approve") ? "approved" : "accepted" } });
      }
      reads.add(path);
      return route.fulfill({ json: { version: "panel/1", entry: "sync", key: "sync", revision: "1", summary, intents: [{ id: "refresh", targetRef: "current" }] } });
    });
    if (width === 390) await page.click(".tabbar .drawer-left-toggle");
    await page.getByRole("button", { name: "설정", exact: true }).click();
    const section = page.locator('[aria-labelledby="settings-extensions"]');
    const toggle = section.getByLabel("sync 켜기", { exact: true });
    const refresh = () => section.getByLabel(/^peer /).click();
    const events = (value: string) => page.waitForFunction(expected => document.body.dataset.events === expected, value);
    await events("M");
    page.once("dialog", dialog => dialog.accept());
    await section.getByText(summary).click();
    await section.locator('[data-accepted="true"]').waitFor();
    const { requestId } = (writes[0] as { body: { requestId: string } }).body;
    assert.match(requestId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(writes, ["approve", "request"].map(step => ({ path: `/api/extensions/sync/panels/sync/${step}`,
      body: { version: "intent/1", entry: "sync", revision: "1", id: "refresh", targetRef: "current", requestId },
    })));
    await toggle.evaluate(el => el.scrollIntoView({ block: "center" }));
    if (process.env.SLOT_EVIDENCE) await page.screenshot({ path: join(process.env.SLOT_EVIDENCE, `mount-${width}.png`) });
    summary = "broken";
    await refresh();
    await events("MAD");
    assert.ok(await toggle.isChecked());
    assert.equal(await section.getByText("동기화 완료 · 12개 항목").count(), 0);
    await toggle.evaluate(el => el.scrollIntoView({ block: "center" }));
    if (process.env.SLOT_EVIDENCE) {
      await page.locator(".toast-text").waitFor({ state: "hidden" });
      await page.screenshot({ path: join(process.env.SLOT_EVIDENCE, `fallback-${width}.png`) });
    }
    await toggle.click();
    await section.locator('input[aria-label="sync 켜기"]:not(:checked):enabled').waitFor();
    summary = "다시 연결됨";
    await toggle.click();
    await events("MADM");
    await section.getByText(summary).waitFor();
    active = "new-page";
    await refresh();
    await events("MADMAD");
    assert.ok(await toggle.isEnabled());
    assert.deepEqual([...reads], ["/api/extensions/sync/panels/sync"]);
    await context.close();
  }
});
