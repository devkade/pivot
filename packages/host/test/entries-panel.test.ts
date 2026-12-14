import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { obj, str } from "@earendil-works/pi-schema";
import { definePivotExtension, definePivotExtensionDefinition } from "@pivot/extension-api";
import { agentBundles, bundledViewGrants } from "../src/agent-entries.ts";
import { composeFromConfig } from "../src/compose.ts";
import { loadPivotConfig } from "../src/config.ts";
import { createEntriesPanel, EntryChangeError, type Applied } from "../src/panels/entries-panel.ts";
import { createSettingsFile } from "../src/settings-file.ts";
import { deferred } from "./kit.ts";

const root = await mkdtemp(join(tmpdir(), "pivot-entries-panel-"));
after(() => rm(root, { recursive: true, force: true }));

const noop = definePivotExtension({ kind: "watchdog", name: "noop", start: async () => {} });
const packages: Record<string, unknown> = {
  "pkg-chat": { pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({ room: str() }), create: () => ({ watchdog: () => noop }) }) },
};
const importPackage = async (specifier: string): Promise<unknown> => {
  if (!(specifier in packages)) throw Object.assign(new Error(`no ${specifier}`), { code: "ERR_MODULE_NOT_FOUND" });
  return packages[specifier];
};

const choice = { provider: "prov", model: "mod" };
const FILE = {
  version: 1,
  instance: "inst",
  models: { main: choice, executor: choice },
  // Hand-written, not the panel's two-space JSON: an untouched file keeps every byte.
  extensions: { room: { package: "pkg-chat", settings: { room: "r1" } } },
};

let counter = 0;
async function setup(content: string = JSON.stringify(FILE), options: { readonly validate?: (candidate: string) => Promise<void> } = {}) {
  const dir = join(root, `d${counter++}`);
  await mkdir(dir, { recursive: true });
  const path = join(dir, "config.json");
  await writeFile(path, content, { mode: 0o600 });
  const reasons: string[] = [];
  const panel = createEntriesPanel({
    settings: createSettingsFile({ path, backupDir: join(dir, "backups"), now: () => new Date("2026-11-13T01:02:03.000Z") }),
    importPackage,
    // The boot's own check, as main.ts wires it.
    validate: options.validate ?? (async (candidate) =>
      void agentBundles(composeFromConfig({ config: await loadPivotConfig({ path: candidate, importPackage }), agentDir: join(dir, "agent") }).agents)),
    apply: (reason): Exclude<Applied, "unchanged"> => {
      reasons.push(reason);
      return "swapping";
    },
  });
  return { dir, path, panel, reasons };
}

test("the panel lists and saves a relative package that boot can load", async () => {
  const alias = { package: "../../../extensions/agent-skills/src/index.ts", settings: {} };
  const skills = { package: "@pivot/agent-skills", settings: {}, enabled: false };
  const { path, dir } = await setup(JSON.stringify({ ...FILE, extensions: { skills, alias } }));
  const load = async (candidate: string) => agentBundles(composeFromConfig({ config: await loadPivotConfig({ path: candidate }), agentDir: join(dir, "agent") }).agents);
  assert.ok((await load(path)).executor.includes("pivot.skills"));
  const panel = createEntriesPanel({
    settings: createSettingsFile({ path, backupDir: join(dir, "backups") }),
    validate: async (candidate) => void await load(candidate),
    apply: () => "restart",
  });
  assert.equal((await panel.list()).find((row) => row.id === "alias")?.scope, "executor");
  assert.equal((await panel.set("alias", { scope: "main" })).entry.scope, "main");
  const saved = await load(path);
  assert.ok(saved.main.includes("pivot.skills"));
  assert.ok(!saved.executor.includes("pivot.skills"));
});

test("the panel lists every entry, the host's own included, with the scopes its package accepts", async () => {
  const { panel } = await setup();
  const rows = await panel.list();
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.deepEqual(
    rows.map((row) => row.id),
    ["room", "tool-bash", "tool-read", "tool-write", "tool-edit", "tool-codemode", "skills", "reply-policy", "messenger", "schedule", "watchdog", "emphasis", "notifications"],
  );
  assert.deepEqual(byId.get("tool-codemode"), { id: "tool-codemode", package: "@pivot/coding-tools", enabled: true, scope: "both", scopes: ["both", "main", "executor"], builtin: true });
  assert.deepEqual(byId.get("room")?.scopes, [], "a package with no scope setting offers no scope");
  assert.deepEqual(byId.get("skills")?.scopes, ["both", "main", "executor"], "skills takes a scope, like a coding tool");
  assert.equal(byId.get("skills")?.scope, "executor", "a scope the settings leave out shows as the package's default");
  assert.equal(byId.get("room")?.builtin, false);
});

test("every shipped extension resolves from the host and is discoverable without configuring it", async () => {
  const { panel, path } = await setup(JSON.stringify({ ...FILE, extensions: {} }));
  const shipped = new Set<string>();
  const base = new URL("../../../extensions/", import.meta.url);
  const host = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  for (const dir of await readdir(base, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const { name } = JSON.parse(await readFile(new URL(`${dir.name}/package.json`, base), "utf8"));
    assert.equal(host.dependencies[name], "workspace:*", name);
    assert.ok((await import(name)).pivotExtension.settingsSchema, name);
    shipped.add(name);
  }
  const rows = await panel.list();
  assert.deepEqual(new Set(rows.map((row) => row.package)), shipped);
  assert.deepEqual(rows.filter((row) => !row.enabled).map((row) => row.id), ["messenger", "schedule", "watchdog", "emphasis", "notifications"]);
  for (const id of ["messenger", "schedule", "watchdog"]) {
    await assert.rejects(panel.set(id, { enabled: true }), EntryChangeError);
  }
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).extensions, {});
});

test("the opt-in display entry enables, disables and re-enables both roles without a channel", async () => {
  const { path, dir } = await setup(JSON.stringify({ ...FILE, extensions: {} }));
  const load = async (candidate: string) => {
    const config = await loadPivotConfig({ path: candidate });
    return composeFromConfig({ config, agentDir: dir, viewGrants: bundledViewGrants(config.entries) });
  };
  const panel = createEntriesPanel({
    settings: createSettingsFile({ path, backupDir: join(dir, "backups") }),
    compose: config => composeFromConfig({ config, agentDir: dir, viewGrants: bundledViewGrants(config.entries) }),
    validate: async candidate => void await load(candidate),
    apply: () => "swapping",
  });
  for (const enabled of [false, true, false, true]) {
    await panel.set("emphasis", { enabled });
    const set = await load(path);
    assert.equal(set.views.get("emphasis")?.catalogs[0]?.terms.length ?? 0, enabled ? 57 : 0);
    const bundles = agentBundles(set.agents);
    for (const bundle of [bundles.main, bundles.executor]) assert.equal(bundle.includes("pivot.emphasis"), enabled);
  }
  await assert.rejects(panel.set("emphasis", { scope: "main" }), EntryChangeError);
});

test("a scope change writes the entry into the file, backs the old file up first and asks for a new process", async () => {
  const { dir, path, panel, reasons } = await setup();
  const before = await readFile(path, "utf8");
  const result = await panel.set("tool-codemode", { scope: "executor" });
  assert.equal(result.applied, "swapping");
  assert.equal(result.entry.scope, "executor");
  const written = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(written.extensions["tool-codemode"], { package: "@pivot/coding-tools", settings: { scope: "executor" } });
  assert.deepEqual(written.extensions.room, FILE.extensions.room, "the other entries are as they were");
  assert.equal(written.instance, "inst");
  const backups = await readdir(join(dir, "backups"));
  assert.deepEqual(backups, ["config-2026-11-13T01-02-03.000Z.json"]);
  assert.equal(await readFile(join(dir, "backups", backups[0]!), "utf8"), before, "the backup is the file before the change, byte for byte");
  assert.equal((await stat(path)).mode & 0o777, 0o600, "the file keeps its mode");
  assert.deepEqual(reasons, ["the page changed extension entry tool-codemode (scope executor)"]);
  assert.deepEqual((await readdir(dir)).sort(), ["backups", "config.json"], "no candidate file is left behind");
});

test("choosing the scope an entry already has by default writes nothing; choosing another writes it", async () => {
  const text = JSON.stringify({ ...FILE, extensions: { ...FILE.extensions, skills: { package: "@pivot/agent-skills", settings: { include: ["*"] } } } });
  const { path, panel, reasons } = await setup(text);
  assert.equal((await panel.set("skills", { scope: "executor" })).applied, "unchanged");
  assert.equal(await readFile(path, "utf8"), text);
  assert.equal((await panel.set("skills", { scope: "both" })).applied, "swapping");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).extensions.skills, { package: "@pivot/agent-skills", settings: { include: ["*"], scope: "both" } });
  assert.deepEqual(reasons, ["the page changed extension entry skills (scope both)"]);
});

test("switching an entry off and on again: off is written as enabled false, on drops the key", async () => {
  const { path, panel } = await setup();
  assert.equal((await panel.set("room", { enabled: false })).entry.enabled, false);
  assert.equal(JSON.parse(await readFile(path, "utf8")).extensions.room.enabled, false);
  assert.equal((await panel.set("room", { enabled: true })).entry.enabled, true);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).extensions.room, FILE.extensions.room);
});

test("a change that asks for what is already there touches nothing: same bytes, no backup, no new process", async () => {
  const text = `{"version":1,"instance":"inst","models":{"main":{"provider":"prov","model":"mod"},"executor":{"provider":"prov","model":"mod"}},"extensions":{"room":{"package":"pkg-chat","settings":{"room":"r1"}}}}`;
  const { dir, path, panel, reasons } = await setup(text);
  assert.equal((await panel.set("tool-bash", { enabled: true, scope: "both" })).applied, "unchanged");
  assert.equal((await panel.set("room", { enabled: true })).applied, "unchanged");
  assert.equal(await readFile(path, "utf8"), text);
  assert.deepEqual(await readdir(dir), ["config.json"]);
  assert.deepEqual(reasons, []);
});

test("a change the boot would refuse is not written: the file, the backups and the process stay as they were", async () => {
  // Off for both roles is fine; what a boot refuses is a scope the package does not take, caught before any write.
  const { dir, path, panel, reasons } = await setup();
  const before = await readFile(path, "utf8");
  await assert.rejects(panel.set("room", { scope: "main" }), (error: unknown) => error instanceof EntryChangeError && error.code === "invalid_input" && /no scope setting/.test(error.message));
  await assert.rejects(panel.set("nope", { enabled: false }), (error: unknown) => error instanceof EntryChangeError && error.code === "not_found");
  assert.equal(await readFile(path, "utf8"), before);
  assert.deepEqual(await readdir(dir), ["config.json"]);
  assert.deepEqual(reasons, []);
});

test("when the boot's check fails on the candidate, its message names the real file and nothing is written", async () => {
  const { dir, path } = await setup();
  const before = await readFile(path, "utf8");
  const panel = createEntriesPanel({
    settings: createSettingsFile({ path, backupDir: join(dir, "backups") }),
    importPackage,
    validate: async (candidate) => {
      throw new Error(`Settings file ${candidate} is invalid: two entries contribute the tool "read"`);
    },
    apply: () => assert.fail("nothing to apply"),
  });
  await assert.rejects(panel.set("tool-read", { scope: "main" }), (error: unknown) => {
    assert.ok(error instanceof EntryChangeError && error.code === "invalid_input");
    assert.match(error.message, /^the change was not written: Settings file .*config\.json is invalid/);
    assert.ok(!error.message.includes(".tmp"), "the candidate's path never reaches the page");
    return true;
  });
  assert.equal(await readFile(path, "utf8"), before);
  assert.deepEqual(await readdir(dir), ["config.json"]);
});

test("a failure after the check (the backup cannot be made) leaves the file as it was and no candidate behind", async () => {
  const { dir, path } = await setup();
  const before = await readFile(path, "utf8");
  await writeFile(join(dir, "not-a-dir"), "");
  const panel = createEntriesPanel({ settings: createSettingsFile({ path, backupDir: join(dir, "not-a-dir", "backups") }), importPackage, validate: async () => undefined, apply: () => assert.fail("nothing to apply") });
  await assert.rejects(panel.set("room", { enabled: false }));
  assert.equal(await readFile(path, "utf8"), before);
  assert.deepEqual((await readdir(dir)).sort(), ["config.json", "not-a-dir"]);
});

test("a settings path that is a link: the file it names is changed, and the link stays a link", async () => {
  const { dir, path } = await setup();
  const link = join(dir, "linked.json");
  await symlink(path, link);
  const panel = createEntriesPanel({ settings: createSettingsFile({ path: link, backupDir: join(dir, "backups") }), importPackage, validate: async () => undefined, apply: () => "swapping" });
  await panel.set("room", { enabled: false });
  assert.ok((await lstat(link)).isSymbolicLink());
  assert.equal(JSON.parse(await readFile(path, "utf8")).extensions.room.enabled, false);
});

test("an entry change refuses its own stale read when an editor saved the file meanwhile, and a retry keeps both", async () => {
  const validating = deferred();
  const release = deferred();
  const boot = async (candidate: string) =>
    void agentBundles(composeFromConfig({ config: await loadPivotConfig({ path: candidate, importPackage }), agentDir: join(root, "agent") }).agents);
  const { path, panel } = await setup(JSON.stringify(FILE), {
    validate: async (candidate) => {
      validating.resolve();
      await release.promise;
      await boot(candidate);
    },
  });
  const pending = panel.set("tool-codemode", { scope: "executor" });
  await validating.promise;
  const edited = JSON.stringify({ ...FILE, instance: "renamed-by-hand" });
  await writeFile(path, edited, { mode: 0o600 });
  release.resolve();
  await assert.rejects(pending, (error: unknown) => error instanceof EntryChangeError && /changed before saving/.test(error.message));
  assert.equal(await readFile(path, "utf8"), edited, "the editor's change is still there, and nothing was written over it");

  const saved = await panel.set("tool-codemode", { scope: "executor" });
  assert.equal(saved.applied, "swapping");
  const written = JSON.parse(await readFile(path, "utf8"));
  assert.equal(written.instance, "renamed-by-hand", "the retry keeps the edit the first attempt was refused for");
  assert.deepEqual(written.extensions["tool-codemode"], { package: "@pivot/coding-tools", settings: { scope: "executor" } });
});
