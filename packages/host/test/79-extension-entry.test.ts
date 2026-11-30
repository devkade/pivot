// Regression tests for extension entry options lost during settings rewrites (#79).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { obj, str } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import { runMigrate } from "../src/migrate.ts";
import { runSetup } from "../src/setup.ts";

const root = await mkdtemp(join(tmpdir(), "pivot-extension-entry-"));
after(() => rm(root, { recursive: true, force: true }));

async function writeConfig(homeDir: string, config: Record<string, unknown>): Promise<string> {
  const botDir = join(homeDir, "bot");
  await mkdir(botDir, { recursive: true });
  const configPath = join(botDir, "config.json");
  await writeFile(configPath, JSON.stringify({ version: 1, instance: "test", ...config }));
  return configPath;
}

test("setup keeps existing entry options when reconfiguring the same package", async () => {
  const homeDir = join(root, "setup");
  const entry = {
    package: "pkg-demo",
    enabled: false,
    provides: ["executor"],
    description: "Custom executor",
    model: { provider: "test", model: "custom" },
    extra: { keep: true },
    settings: { room: "old", obsolete: true },
  };
  const configPath = await writeConfig(homeDir, { extensions: { demo: entry } });
  const settings = { room: "new" };
  await runSetup({
    argv: ["demo"],
    homeDir,
    configPath,
    importPackage: async (specifier) => {
      assert.equal(specifier, "pkg-demo");
      return {
        pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({ room: str() }), create: () => ({}) }),
        setup: async () => ({ settings }),
      };
    },
    choose: async () => assert.fail("setup should not prompt"),
    log: () => {},
  });
  const written = JSON.parse(await readFile(configPath, "utf8"));
  assert.deepEqual(written.extensions.demo, { ...entry, settings });
});

test("setup drops old attach options when replacing an enabled extension package", async () => {
  const homeDir = join(root, "swap");
  const old = {
    package: "pkg-old",
    enabled: true,
    provides: ["executor"],
    description: "Custom executor",
    model: { provider: "test", model: "custom" },
    settings: { room: "old" },
  };
  const configPath = await writeConfig(homeDir, { extensions: { demo: old, other: old } });
  const settings = { room: "new" };
  const lines: string[] = [];
  await runSetup({
    argv: ["demo", "--package", "pkg-new"],
    homeDir,
    configPath,
    importPackage: async () => ({
      pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({ room: str() }), create: () => ({}) }),
      setup: async () => ({ settings }),
    }),
    choose: async () => assert.fail("setup should not prompt"),
    log: (line) => lines.push(line),
  });
  const written = JSON.parse(await readFile(configPath, "utf8"));
  assert.deepEqual(written.extensions, { demo: { package: "pkg-new", enabled: true, settings }, other: old });
  assert.ok(lines.some((line) => /reset.*provides.*description.*model/.test(line)));
});

test("settings migration adds legacy skills settings without dropping existing entry options", async () => {
  const homeDir = join(root, "migrate");
  const entry = {
    package: "pkg-custom-skills",
    enabled: false,
    provides: ["agent"],
    description: "Custom skills",
    model: { provider: "test", model: "custom" },
    extra: { keep: true },
    settings: { include: ["custom"] },
  };
  const paths = ["/legacy/skills"];
  const configPath = await writeConfig(homeDir, {
    executors: { builtin: { skills: { include: ["legacy"], paths } } },
    extensions: { skills: entry },
  });
  const lines: string[] = [];
  const code = await runMigrate({
    env: { PIVOT_HOME: homeDir },
    home: homeDir,
    settingsOnly: true,
    log: (line) => lines.push(line),
    error: (line) => lines.push(line),
  });
  assert.equal(code, 0, lines.join("\n"));
  const written = JSON.parse(await readFile(configPath, "utf8"));
  assert.deepEqual(written.executors.builtin, {});
  assert.deepEqual(written.extensions.skills, { ...entry, settings: { ...entry.settings, paths } });
});
