import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { entryId } from "@pivot/extension-api";
import { ACTIVE_PAGE, PAGE_FILES, pageHashes, publishPage } from "../src/console-page.ts";
import { withWeb } from "../src/panels/web.ts";
import { assetOf, buildIdOf, readAsset } from "../src/server/assets.ts";
import { planUpdate } from "../src/update/plan.ts";
import { pageKey } from "../src/update/stage.ts";

test("the active slot follows publication while the previous tab retains its addressed assets", async t => {
  const root = await mkdtemp(join(tmpdir(), "web-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const live = join(root, "dist");
  const slot = { entry: entryId("sync"), key: "status", panelKey: "summary", slot: "status", version: "slot/1" } as const;
  const owner = { entryId: "sync", packageName: "sample" };
  const row = { id: "sync", package: "sample", enabled: true, builtin: false, scopes: [] };
  const entries = withWeb({ list: async () => [row, { ...row, id: "other" }], set: async () => assert.fail() }, live, [owner],
    new Map([["sync", { version: "view/1", catalogs: [], slots: [slot] }]]));
  const publish = async (script: string) => {
    const stage = await mkdtemp(join(root, "build-"));
    for (const file of PAGE_FILES) await writeFile(join(stage, file), file === "index.html" ? '<script src="/app.js"></script>' : script);
    await publishPage(stage, live, undefined, await pageHashes(stage));
    const digest = buildIdOf(Buffer.from(script));
    const html = await readAsset(live, assetOf("index.html")!);
    assert.ok(html.body?.includes(`app.js?v=${digest}`));
    assert.deepEqual(await entries.list(), [{ ...row, web: { digest, slots: [slot] } }, { ...row, id: "other" }]);
    return readFile(join(live, ACTIVE_PAGE), "utf8");
  };
  assert.deepEqual((await entries.list())[0], row);
  const old = await publish("first");
  await publish("second");
  for (const file of ["app.js", "diagram.js"]) {
    const asset = await readAsset(live, assetOf(`${old}/${file}`)!);
    assert.equal(asset.body?.toString(), "first");
  }
  row.enabled = false;
  assert.deepEqual((await entries.list())[0], row);
  row.enabled = true;
  row.package = "other";
  assert.deepEqual((await entries.list())[0], row);
});

test("web-only inputs invalidate the UI cache without changing server activation", async t => {
  const root = await mkdtemp(join(tmpdir(), "web-key-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vite = join(root, "packages/console/node_modules/vite");
  await mkdir(vite, { recursive: true });
  await writeFile(join(vite, "package.json"), "{}");
  const path = "extensions/sync/web/status.ts";
  for (const source of ["watcher", "checkout"] as const) {
    const plan = planUpdate({ source, paths: [path], active: { installOwed: false }, target: {} });
    assert.deepEqual(plan.blocks, []);
    assert.deepEqual(plan.needs, ["console"]);
  }
  const before = await pageKey(root);
  await mkdir(join(root, "extensions/sync/web"), { recursive: true });
  await writeFile(join(root, path), "first");
  const first = await pageKey(root);
  assert.notEqual(first, before);
  await writeFile(join(root, path), "second");
  assert.notEqual(await pageKey(root), first);
  await rm(join(root, path));
  assert.equal(await pageKey(root), before);
});

test("shared A2UI sources invalidate the page and replace the host", async t => {
  const root = await mkdtemp(join(tmpdir(), "a2ui-key-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vite = join(root, "packages/console/node_modules/vite");
  await mkdir(vite, { recursive: true });
  await writeFile(join(vite, "package.json"), "{}");
  const path = "packages/a2ui/src/catalogs.ts";
  await mkdir(join(root, "packages/a2ui/src"), { recursive: true });
  await writeFile(join(root, path), "first");
  const first = await pageKey(root);
  await writeFile(join(root, path), "second");
  assert.notEqual(await pageKey(root), first);
});

test("both update paths rebuild the Console and swap the host for A2UI", () => {
  for (const source of ["watcher", "checkout"] as const) {
    const plan = (path: string) => planUpdate({ source, paths: [path], active: { installOwed: false }, target: {} });
    const catalog = plan("packages/a2ui/src/catalogs.ts");
    assert.deepEqual(catalog.blocks, []);
    assert.deepEqual(catalog.needs, ["console", "restart"]);
    assert.deepEqual(plan("packages/a2ui/package.json").needs, ["deps", "console", "restart"]);
    assert.deepEqual(plan("packages/a2ui/test/ids.test.ts").needs, []);
    assert.deepEqual(plan("packages/a2ui/src/migrate.ts").blocks, ["schema"]);
    assert.deepEqual(plan("packages/unknown/src/index.ts").blocks, ["unknown"]);
  }
});
