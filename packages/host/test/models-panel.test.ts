import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Models } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import type { LiveSettings } from "@pivot/core";
import { loadPivotConfig } from "../src/config.ts";
import { buildModels } from "../src/models.ts";
import { createModelsPanel, ModelChangeError, type ModelsApplied } from "../src/panels/models-panel.ts";
import { createSettingsFile } from "../src/settings-file.ts";
import { deferred } from "./kit.ts";

const root = await mkdtemp(join(tmpdir(), "pivot-models-panel-"));
after(() => rm(root, { recursive: true, force: true }));

// Pi's registry, as the boot has it: two models per role, so a choice can move.
function registry(): Models {
  const models = createModels();
  models.setProvider(fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1" }, { id: "main-2" }] }).provider);
  models.setProvider(fauxProvider({ provider: "faux-exec", api: "faux-exec", models: [{ id: "exec-1" }, { id: "exec-2" }] }).provider);
  return models;
}

const models = registry();

// Hand-written on purpose: the panel rewrites the file in its own shape, and a change that writes nothing must not.
const FILE = `{
  "version": 1,
  "instance": "inst",
  "models": {
    "main": { "provider": "faux-main", "model": "main-1" },
    "executor": { "provider": "faux-exec", "model": "exec-1" },
    "thinkingLevel": "medium"
  },
  "extensions": {}
}
`;

let counter = 0;
async function setup(options: { readonly content?: string; readonly effective?: () => LiveSettings | undefined; readonly validate?: (candidate: string) => Promise<void> } = {}) {
  const dir = join(root, `d${counter++}`);
  await mkdir(dir, { recursive: true });
  const path = join(dir, "config.json");
  await writeFile(path, options.content ?? FILE, { mode: 0o600 });
  const applied: LiveSettings[] = [];
  // What the running Pivot resolved, updated the way main.ts's own reconfigure updates it.
  let running: LiveSettings | undefined;
  const panel = createModelsPanel({
    settings: createSettingsFile({ path, backupDir: join(dir, "backups"), now: () => new Date("2026-11-17T01:02:03.000Z") }),
    // The boot's and check-config's own check, as main.ts wires it.
    validate: options.validate ?? (async (candidate) => void (await buildModels(await loadPivotConfig({ path: candidate }), models))),
    apply: async (live): Promise<Exclude<ModelsApplied, "unchanged">> => {
      applied.push(live);
      running = { ...(running ?? {}), ...live };
      return "live";
    },
    ...(options.effective === undefined ? { effective: () => running } : { effective: options.effective }),
  });
  return { dir, path, panel, applied };
}

test("the view lists both roles as the file holds them, naming the file and whether the running Pivot resolved them", async () => {
  const { path, panel } = await setup({
    effective: () => ({ mainModel: { provider: "faux-main", modelId: "main-1" }, executorModel: { provider: "faux-exec", modelId: "exec-1" }, thinkingLevel: "medium" }),
  });
  assert.deepEqual(await panel.list(), [
    { role: "main", model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "medium", source: "settings", path, inEffect: true },
    { role: "executor", model: { provider: "faux-exec", model: "exec-1" }, inheritedThinkingLevel: "medium", source: "settings", path, inEffect: true },
  ]);
});

test("Executor rows distinguish explicit, inherited and higher-priority built-in levels", async () => {
  const content = JSON.parse(FILE);
  delete content.models.thinkingLevel;
  content.models.executor.thinkingLevel = "high";
  content.executors = { builtin: { thinking: "low" } };
  const { panel, path } = await setup({ content: JSON.stringify(content) });
  const row = (await panel.list())[1]!;
  assert.equal(row.thinkingLevel, "high");
  assert.equal(row.inheritedThinkingLevel, "medium");
  assert.equal(row.builtinThinkingLevel, "low");
  await panel.set("executor", { thinkingLevel: null });
  const saved = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(saved.executors, { builtin: { thinking: "low" } });
  assert.equal(Object.hasOwn(saved.models, "thinkingLevel"), false);
  assert.deepEqual(saved.models.main, content.models.main);
});

test("a level-only save keeps the Executor default and its built-in model override (#535)", async () => {
  const content = JSON.parse(FILE);
  const builtin = { provider: "faux-exec", model: "exec-2" };
  content.executors = { builtin: { model: builtin } };
  const { panel, path } = await setup({ content: JSON.stringify(content) });
  const [main, executor] = await panel.list();
  assert.equal(Object.hasOwn(main!, "builtinModel"), false);
  assert.deepEqual(executor!.model, content.models.executor);
  assert.partialDeepStrictEqual(executor, { builtinModel: builtin });
  const { row } = await panel.set("executor", { thinkingLevel: "high" });
  assert.partialDeepStrictEqual(row, { builtinModel: builtin });
  assert.equal(row.thinkingLevel, "high");
  content.models.executor.thinkingLevel = "high";
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), content);
});

test("nothing running yet: the rows say the choice is the file's and has not been resolved", async () => {
  const { panel } = await setup();
  assert.deepEqual(
    (await panel.list()).map((row) => row.inEffect),
    [false, false],
  );
});

test("choosing Main's model writes models.main, keeps every other key, backs the old file up and applies the live settings", async () => {
  const { dir, path, panel, applied } = await setup();
  const result = await panel.set("main", { model: { provider: "faux-main", model: "main-2" } });
  assert.equal(result.applied, "live");
  assert.deepEqual(result.row, { role: "main", model: { provider: "faux-main", model: "main-2" }, thinkingLevel: "medium", source: "settings", path, inEffect: true }, "the row a caller gets back says the running Pivot took it");

  const written = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  assert.deepEqual(written.models, { main: { provider: "faux-main", model: "main-2" }, executor: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "medium" }, "the Executor and the level are untouched");
  assert.equal(written.instance, "inst");
  assert.deepEqual(written.extensions, {}, "nothing outside models is the panel's to edit");

  assert.deepEqual(await readdir(join(dir, "backups")), ["config-2026-11-17T01-02-03.000Z.json"]);
  assert.equal(await readFile(join(dir, "backups", "config-2026-11-17T01-02-03.000Z.json"), "utf8"), FILE, "the backup is the file that was there");

  assert.deepEqual(applied, [
    { mainModel: { provider: "faux-main", modelId: "main-2" }, executorModel: { provider: "faux-exec", modelId: "exec-1" }, thinkingLevel: "medium", executorThinkingLevel: "medium", maxTurns: null, inputMode: "queue" },
  ]);
});

// A model-only save must not clear a level saved independently.
test("choosing the Executor's model keeps the thinking level the file already holds", async () => {
  const { path, panel } = await setup({
    content: FILE.replace('"executor": { "provider": "faux-exec", "model": "exec-1" }', '"executor": { "provider": "faux-exec", "model": "exec-1", "thinkingLevel": "high" }'),
  });
  await panel.set("executor", { model: { provider: "faux-exec", model: "exec-2" } });
  assert.deepEqual((JSON.parse(await readFile(path, "utf8")) as { models: { executor: object } }).models.executor, { provider: "faux-exec", model: "exec-2", thinkingLevel: "high" });
});

test("choosing the Executor's model touches models.executor alone", async () => {
  const { path, panel, applied } = await setup();
  const result = await panel.set("executor", { model: { provider: "faux-exec", model: "exec-2" } });
  assert.deepEqual(result.row.model, { provider: "faux-exec", model: "exec-2" });
  assert.deepEqual((JSON.parse(await readFile(path, "utf8")) as { models: unknown }).models, {
    main: { provider: "faux-main", model: "main-1" },
    executor: { provider: "faux-exec", model: "exec-2" },
    thinkingLevel: "medium",
  });
  assert.deepEqual(applied[0]?.executorModel, { provider: "faux-exec", modelId: "exec-2" });
  assert.equal(Object.hasOwn((JSON.parse(await readFile(path, "utf8")) as { models: { executor: object } }).models.executor, "thinkingLevel"), false, "no level is invented");
});

test("Main's thinking level is written, and null drops the key so the host's own default applies again", async () => {
  const { path, panel } = await setup();
  await panel.set("main", { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "high" });
  assert.equal((JSON.parse(await readFile(path, "utf8")) as { models: { thinkingLevel?: string } }).models.thinkingLevel, "high");
  const cleared = await panel.set("main", { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: null });
  assert.equal(cleared.row.thinkingLevel, undefined);
  assert.equal(Object.hasOwn((JSON.parse(await readFile(path, "utf8")) as { models: object }).models, "thinkingLevel"), false);
});

test("a level-only change keeps the model the file holds now, whatever the caller last read", async () => {
  const { path, panel } = await setup();
  // Queued behind a save in flight: the level change reads the file when it takes its turn, not when it was asked.
  const [, result] = await Promise.all([panel.set("main", { model: { provider: "faux-main", model: "main-2" } }), panel.set("main", { thinkingLevel: "high" })]);
  assert.deepEqual(result.row.model, { provider: "faux-main", model: "main-2" });
  assert.deepEqual((JSON.parse(await readFile(path, "utf8")) as { models: unknown }).models, {
    main: { provider: "faux-main", model: "main-2" },
    executor: { provider: "faux-exec", model: "exec-1" },
    thinkingLevel: "high",
  });
  await assert.rejects(panel.set("executor", {}), ModelChangeError);
  await assert.rejects(panel.set("main", {}), ModelChangeError, "no model and no level names nothing to change");
});

test("Executor level-only saves preserve a newer model and Main; clearing restores inheritance", async () => {
  const { path, panel, applied } = await setup();
  await panel.set("executor", { model: { provider: "faux-exec", model: "exec-2" } });
  const saved = await panel.set("executor", { thinkingLevel: "high" });
  assert.equal(saved.row.thinkingLevel, "high");
  assert.equal(saved.row.inheritedThinkingLevel, "medium");
  assert.deepEqual((JSON.parse(await readFile(path, "utf8"))).models, {
    main: { provider: "faux-main", model: "main-1" },
    executor: { provider: "faux-exec", model: "exec-2", thinkingLevel: "high" }, thinkingLevel: "medium",
  });
  assert.equal(applied.at(-1)?.thinkingLevel, "medium");
  assert.equal(applied.at(-1)?.executorThinkingLevel, "high");
  await panel.set("main", { thinkingLevel: "low" });
  const cleared = await panel.set("executor", { thinkingLevel: null });
  assert.equal(cleared.row.thinkingLevel, undefined);
  const afterClear = JSON.parse(await readFile(path, "utf8"));
  assert.equal(Object.hasOwn(afterClear.models.executor, "thinkingLevel"), false);
  assert.equal(afterClear.models.thinkingLevel, "low", "clearing the Executor must not erase the shared default");
  assert.deepEqual(afterClear.models.main, { provider: "faux-main", model: "main-1" });
  assert.equal(applied.at(-1)?.executorThinkingLevel, "low");
  assert.equal((await panel.set("executor", { thinkingLevel: null })).applied, "unchanged");
});

test("Executor level save refuses a concurrent external edit", async () => {
  const validating = deferred();
  const release = deferred();
  const { path, panel } = await setup({ validate: async () => { validating.resolve(); await release.promise; } });
  const pending = panel.set("executor", { thinkingLevel: "high" });
  await validating.promise;
  const edited = FILE.replace('"medium"', '"low"');
  await writeFile(path, edited);
  release.resolve();
  await assert.rejects(pending, /changed before saving/);
  assert.equal(await readFile(path, "utf8"), edited);
});

test("a choice the file already holds touches nothing: same bytes, no backup, nothing applied", async () => {
  const { dir, path, panel, applied } = await setup();
  const result = await panel.set("main", { model: { provider: "faux-main", model: "main-1" } });
  assert.equal(result.applied, "unchanged");
  assert.equal(await readFile(path, "utf8"), FILE);
  assert.deepEqual(applied, []);
  await assert.rejects(readdir(join(dir, "backups")), "no backups directory was even made");
});

test("a model the boot would refuse is not written: the file and the backups stay, and the error names the real file", async () => {
  const { dir, path, panel, applied } = await setup();
  await assert.rejects(
    panel.set("main", { model: { provider: "faux-main", model: "main-9" } }),
    (error: unknown) =>
      error instanceof ModelChangeError &&
      error.code === "invalid_input" &&
      /the change was not written/.test(error.message) &&
      /models\.main\.model/.test(error.message) &&
      error.message.includes(path) &&
      !error.message.includes(".models-"),
  );
  assert.equal(await readFile(path, "utf8"), FILE, "the file is the one that was there");
  assert.deepEqual(applied, [], "nothing was applied to a running Pivot");
  await assert.rejects(readdir(join(dir, "backups")));
});

test("a provider the registry does not know and invalid Executor levels are refused before writing", async () => {
  const { path, panel } = await setup();
  await assert.rejects(panel.set("main", { model: { provider: "nowhere", model: "x" } }), (error: unknown) => error instanceof ModelChangeError && /models\.main\.provider/.test(error.message));
  await assert.rejects(
    panel.set("executor", { model: { provider: "faux-exec", model: "exec-2" }, thinkingLevel: "loud" as never }),
    (error: unknown) => error instanceof ModelChangeError && /thinkingLevel/.test(error.message),
  );
  assert.equal(await readFile(path, "utf8"), FILE);
});

test("a write that cannot be backed up leaves the file as it was and no candidate behind", async () => {
  const { dir, path, panel } = await setup();
  // A file where the backups directory should be: mkdir fails after the candidate passed the check.
  await writeFile(join(dir, "backups"), "not a directory");
  await assert.rejects(panel.set("main", { model: { provider: "faux-main", model: "main-2" } }));
  assert.equal(await readFile(path, "utf8"), FILE);
  assert.deepEqual((await readdir(dir)).sort(), ["backups", "config.json"], "no candidate file is left");
});

test("a models section that does not load is refused instead of half-shown", async () => {
  const { panel } = await setup({ content: JSON.stringify({ version: 1, instance: "inst", models: { main: { provider: "faux-main", model: "main-1" } }, extensions: {} }) });
  await assert.rejects(panel.list(), (error: unknown) => error instanceof ModelChangeError && /models do not load/.test(error.message));
});

test("a save refuses its own stale read when an editor saved the file meanwhile, and a retry keeps both", async () => {
  const validating = deferred();
  const release = deferred();
  const { path, panel } = await setup({
    validate: async (candidate) => {
      validating.resolve();
      await release.promise;
      await buildModels(await loadPivotConfig({ path: candidate }), models);
    },
  });
  // The panel has read the file and is checking its staged copy when an editor saves an unrelated setting.
  const pending = panel.set("main", { model: { provider: "faux-main", model: "main-2" } });
  await validating.promise;
  const edited = FILE.replace('"exec-1"', '"exec-2"');
  await writeFile(path, edited, { mode: 0o600 });
  release.resolve();
  await assert.rejects(pending, (error: unknown) => error instanceof ModelChangeError && /changed before saving/.test(error.message));
  assert.equal(await readFile(path, "utf8"), edited, "the editor's setting is still there, and nothing was written over it");

  const saved = await panel.set("main", { model: { provider: "faux-main", model: "main-2" } });
  assert.equal(saved.applied, "live");
  const after = await readFile(path, "utf8");
  assert.match(after, /"model": "main-2"/, "the retry writes the change");
  assert.match(after, /"model": "exec-2"/, "and keeps the edit the first attempt was refused for");
});
