import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { LiveSettings } from "@pivot/core";
import { INPUT_MODES } from "../src/config.ts";
import { createInputPanel, InputChangeError, type InputApplied } from "../src/panels/input-panel.ts";
import { createSettingsFile } from "../src/settings-file.ts";

const root = await mkdtemp(join(tmpdir(), "pivot-input-panel-"));
after(() => rm(root, { recursive: true, force: true }));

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
  let running: LiveSettings | undefined;
  const panel = createInputPanel({
    settings: createSettingsFile({ path, backupDir: join(dir, "backups"), now: () => new Date("2026-11-17T01:02:03.000Z") }),
    validate: options.validate ?? (async () => {}),
    apply: async (live): Promise<Exclude<InputApplied, "unchanged">> => {
      applied.push(live);
      running = { ...(running ?? {}), ...live };
      return "live";
    },
    ...(options.effective === undefined ? { effective: () => running } : { effective: options.effective }),
  });
  return { dir, path, panel, applied };
}

test("the view names the mode the file holds, the file, and whether the running Pivot took it", async () => {
  const { path, panel } = await setup({ effective: () => ({ inputMode: "queue" }) });
  assert.deepEqual(await panel.list(), { mode: "queue", source: "settings", path, inEffect: true }, "an absent key is the default the loader applies");
});

test("the view also identifies the active mode when the settings file differs", async () => {
  const { panel } = await setup({ effective: () => ({ inputMode: "steer" }) });
  assert.equal((await panel.list()).runningMode, "steer");
});

test("choosing steer writes input.mode, keeps every other key, backs the old file up and applies the live settings", async () => {
  const { dir, panel, applied } = await setup();
  const result = await panel.set("steer");
  assert.equal(result.applied, "live");
  assert.deepEqual(result.row, { mode: "steer", source: "settings", path: (await panel.list()).path, inEffect: true }, "the row a caller gets back says the running Pivot took it");

  const written = JSON.parse(await readFile(join(dir, "config.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(written.input, { mode: "steer" });
  assert.equal(written.instance, "inst");
  assert.deepEqual(written.models, { main: { provider: "faux-main", model: "main-1" }, executor: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "medium" }, "nothing outside input is the panel's to edit");
  assert.deepEqual(written.extensions, {});
  assert.equal((await readdir(join(dir, "backups"))).length, 1, "the file this replaced is kept");

  const live = applied.at(-1)!;
  assert.equal(live.inputMode, "steer");
  assert.deepEqual(live.mainModel, { provider: "faux-main", modelId: "main-1" }, "the whole live set is applied, so the reload and this click agree");
  assert.equal(live.maxTurns, null);
});

test("the mode the file already holds writes nothing and applies nothing", async () => {
  const { dir, panel, applied } = await setup();
  const result = await panel.set("queue");
  assert.equal(result.applied, "unchanged");
  assert.deepEqual(applied, []);
  assert.equal(JSON.parse(await readFile(join(dir, "config.json"), "utf8")).input, undefined, "an absent key is left absent");
});

test("a mode the settings file does not accept is refused before anything is written", async () => {
  const { dir, panel } = await setup();
  await assert.rejects(panel.set("join" as never), (error: unknown) => error instanceof InputChangeError && error.code === "invalid_input");
  assert.equal(JSON.parse(await readFile(join(dir, "config.json"), "utf8")).input, undefined);
  assert.deepEqual([...INPUT_MODES], ["queue", "steer"]);
});

test("a write the boot's own check refuses changes nothing", async () => {
  const { dir, panel } = await setup({ validate: async () => await Promise.reject(new Error("no credential")) });
  await assert.rejects(panel.set("steer"), (error: unknown) => error instanceof InputChangeError && /no credential/.test(error.message));
  assert.equal(JSON.parse(await readFile(join(dir, "config.json"), "utf8")).input, undefined, "the file the person had is untouched");
  assert.deepEqual(await readdir(dir), ["config.json"], "no backup was taken of a file nothing replaced");
});

test("a file whose input does not load is refused rather than half-shown", async () => {
  const content = JSON.parse(FILE);
  content.input = { mode: "maybe" };
  const { panel } = await setup({ content: JSON.stringify(content) });
  await assert.rejects(panel.list(), (error: unknown) => error instanceof InputChangeError && /check-config/.test(error.message));
});
