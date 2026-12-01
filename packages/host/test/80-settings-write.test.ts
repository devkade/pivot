// Regression tests for interrupted config replacements in setup and migration (#80).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { obj, str } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type SetupContext } from "@pivot/extension-api";
import { runMigrate } from "../src/migrate.ts";
import { runSetup } from "../src/setup.ts";

const original = '{ "version": 1, "instance": "test", "plugins": {} }\n';

interface Fixture {
  readonly home: string;
  readonly botDir: string;
  readonly configPath: string;
  readonly backupDir: string;
}

async function fixture(t: TestContext): Promise<Fixture> {
  const home = await mkdtemp(join(tmpdir(), "pivot-settings-write-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const botDir = join(home, "bot");
  const stateDir = join(botDir, "state");
  const configPath = join(botDir, "config.json");
  await mkdir(stateDir, { recursive: true });
  await writeFile(configPath, original);
  return { home, botDir, configPath, backupDir: join(stateDir, "backups") };
}

const writers = {
  setup: ({ home, configPath }: Fixture) => runSetup({
    argv: ["demo", "--package", "pkg-demo"],
    homeDir: home,
    configPath,
    importPackage: async () => ({
      pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({ room: str() }), create: () => ({}) }),
      setup: async () => ({ settings: { room: "new" } }),
    }),
    choose: async () => assert.fail("setup should not prompt"),
    log: () => {},
  }),
  migration: ({ home }: Fixture) => runMigrate({
    env: { PIVOT_HOME: home },
    home,
    settingsOnly: true,
    log: () => {},
    error: assert.fail,
  }),
};

for (const [name, write] of Object.entries(writers)) {
  test(`${name}: a failed backup leaves the original config byte-for-byte intact`, async (t) => {
    const files = await fixture(t);
    // A regular file at the backup path fails mkdir even when the tests run as root.
    await writeFile(files.backupDir, "not a directory");
    const outcome = await write(files).then(() => undefined, (error: unknown) => error);
    assert.equal(await readFile(files.configPath, "utf8"), original);
    assert.deepEqual((await readdir(files.botDir)).sort(), ["config.json", "state"]);
    assert.ok(outcome instanceof Error, "the failed write must be reported");
  });

  test(`${name}: a successful rewrite saves the previous config in backups`, async (t) => {
    const files = await fixture(t);
    await write(files);
    assert.notEqual(await readFile(files.configPath, "utf8"), original);
    const backups = await readdir(files.backupDir);
    assert.equal(backups.length, 1);
    assert.equal(await readFile(join(files.backupDir, backups[0]!), "utf8"), original);
  });
}

test("setup: first-time setup refuses to replace a config created while choosing settings", async (t) => {
  const files = await fixture(t);
  await rm(files.configPath);
  await assert.rejects(runSetup({
    argv: ["demo", "--package", "pkg-demo", "--instance", "test"],
    homeDir: files.home,
    configPath: files.configPath,
    importPackage: async () => ({
      pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({ room: str() }), create: () => ({}) }),
      setup: async () => {
        await writeFile(files.configPath, original);
        return { settings: { room: "new" } };
      },
    }),
    choose: async () => assert.fail("setup should not prompt"),
    log: () => {},
  }), { code: "EEXIST" });
  assert.equal(await readFile(files.configPath, "utf8"), original);
});

test("setup: refuses to replace an existing config edited while choosing settings", async (t) => {
  const files = await fixture(t);
  await writeFile(files.configPath, '{ "version": 1, "instance": "test", "extensions": {} }\n');
  const edited = '{ "version": 1, "instance": "test", "timeZone": "UTC", "extensions": {} }\n';
  await assert.rejects(runSetup({
    argv: ["demo", "--package", "pkg-demo"],
    homeDir: files.home,
    configPath: files.configPath,
    importPackage: async () => ({
      pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({ room: str() }), create: () => ({}) }),
      setup: async ({ choose }: SetupContext) => ({ settings: { room: await choose("Room?", []) } }),
    }),
    choose: async () => {
      await writeFile(files.configPath, edited);
      return "new";
    },
    log: () => {},
  }), /changed.*run setup again/);
  assert.equal(await readFile(files.configPath, "utf8"), edited);
  await assert.rejects(readdir(files.backupDir), { code: "ENOENT" });
});
