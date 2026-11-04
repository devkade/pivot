import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { compile, obj, str } from "@earendil-works/pi-schema";
import { definePivotPlugin, definePivotPluginDefinition, type SetupContext, type SetupResult } from "@pivot/plugin-sdk";
import { configJsonSchema } from "../src/config-schema.ts";
import { loadPivotConfig } from "../src/config.ts";
import { HostSetupError, runSetup } from "../src/setup.ts";

const TOKEN = "token-that-must-never-be-printed-or-logged";
const root = await mkdtemp(join(tmpdir(), "pivot-host-setup-"));
after(() => rm(root, { recursive: true, force: true }));

const noop = definePivotPlugin({ kind: "watchdog", name: "noop", start: async () => {} });
const definition = definePivotPluginDefinition({
  kind: "watchdog",
  settingsSchema: obj({ room: str() }),
  create: () => () => noop,
});

let contexts: SetupContext[] = [];
let result: SetupResult = { settings: { room: "r1" } };
const packages: Record<string, unknown> = {
  "pkg-chat": {
    pivotPlugin: definition,
    setup: async (context: SetupContext) => {
      contexts.push(context);
      return result;
    },
  },
  "pkg-nosetup": { pivotPlugin: definition },
};
const importPackage = async (specifier: string): Promise<unknown> => {
  if (!(specifier in packages)) throw new Error("not installed");
  return packages[specifier];
};

let counter = 0;
function paths() {
  const dir = join(root, `case-${counter++}`);
  return { dir, authPath: join(dir, "bot", "auth.json"), configPath: join(dir, "bot", "config.json") };
}

function deps(p: ReturnType<typeof paths>, argv: string[], lines: string[] = []) {
  return {
    argv,
    homeDir: p.dir,
    configPath: p.configPath,
    importPackage,
    choose: async () => "unused",
    log: (line: string) => void lines.push(line),
  };
}

async function rejection(promise: Promise<unknown>): Promise<HostSetupError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof HostSetupError, `a HostSetupError, got ${String(error)}`);
    assert.ok(!error.message.includes(TOKEN), "no token in the error");
    return error;
  }
  assert.fail("expected a rejection");
}

describe("host setup", () => {
  it("writes only config.json, never auth.json, and the entry is one the loader accepts", async () => {
    const p = paths();
    contexts = [];
    const lines: string[] = [];
    const choice = { provider: "prov", model: "mod" };
    const provider = { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "mod" }] };
    await mkdir(join(p.dir, "bot"), { recursive: true });
    await writeFile(p.configPath, JSON.stringify({ version: 1, instance: "inst-1", providers: { prov: provider }, models: { main: choice, executor: choice }, plugins: {} }));
    await runSetup(deps(p, ["chat", "--package", "pkg-chat", "--bot", "B7"], lines));
    await assert.rejects(stat(p.authPath), "setup creates no credential file");
    const loaded = await loadPivotConfig({ path: p.configPath, importPackage });
    assert.equal(loaded.instance, "inst-1");
    assert.deepEqual(loaded.providers, { prov: provider }, "setup keeps the providers section");
    assert.deepEqual(loaded.models, { main: choice, executor: choice }, "setup keeps the models section");
    assert.deepEqual(loaded.entries.map((e) => [e.entryId, e.packageName, e.settings]), [["chat", "pkg-chat", { room: "r1" }]]);
    const written = JSON.parse(await readFile(p.configPath, "utf8"));
    assert.equal(written.$schema, "./config.schema.json");
    const schemaFile = JSON.parse(await readFile(join(p.dir, "bot", "config.schema.json"), "utf8"));
    assert.deepEqual(schemaFile, JSON.parse(JSON.stringify(configJsonSchema(loaded.entries))));
    assert.equal(compile(schemaFile).check(written), true, "the generated schema validates the file setup wrote");
    assert.deepEqual(contexts[0]?.options, { bot: "B7" }, "unused flags reach the plugin, the host's own do not");
    assert.equal(contexts[0]?.entryId, "chat");
    assert.equal(contexts[0]?.homeDir, p.dir);
    assert.ok(lines.length === 1 && lines[0]!.includes(p.configPath) && !lines[0]!.includes("auth"), "the log line names only the settings file");
  });

  it("merges into an existing config, keeping other entries, and leaves an existing auth.json untouched", async () => {
    const p = paths();
    await runSetup(deps(p, ["chat", "--package", "pkg-chat", "--instance", "inst-1"]));
    const authText = JSON.stringify({ "some-provider": { type: "api_key", key: "keep-me" } });
    await mkdir(join(p.dir, "bot"), { recursive: true });
    await writeFile(p.authPath, authText, { mode: 0o644 });
    const config = JSON.parse(await readFile(p.configPath, "utf8"));
    config.$schema = "./config.schema.json";
    config.plugins.second = { package: "pkg-chat", settings: { room: "r2" } };
    await writeFile(p.configPath, JSON.stringify(config));
    result = { settings: { room: "r9" } };
    await runSetup(deps(p, ["chat"]));
    assert.equal(await readFile(p.authPath, "utf8"), authText);
    assert.equal((await stat(p.authPath)).mode & 0o777, 0o644, "setup does not touch the credential file at all");
    const written = JSON.parse(await readFile(p.configPath, "utf8"));
    assert.equal(written.$schema, "./config.schema.json");
    assert.equal(written.instance, "inst-1");
    assert.deepEqual(written.plugins.chat.settings, { room: "r9" });
    assert.deepEqual(written.plugins.second.settings, { room: "r2" });
    result = { settings: { room: "r1" } };
  });

  it("writes nothing when the plugin's settings fail its own schema", async () => {
    const p = paths();
    result = { settings: { room: 5 } };
    await rejection(runSetup(deps(p, ["chat", "--package", "pkg-chat", "--instance", "i"])));
    await assert.rejects(stat(p.configPath));
    result = { settings: { room: "r1" } };
  });

  it("explains a missing package, instance, setup export or argument", async () => {
    const p = paths();
    assert.match((await rejection(runSetup(deps(p, ["chat", "--instance", "i"])))).message, /pass --package/);
    assert.match((await rejection(runSetup(deps(p, ["chat", "--package", "pkg-chat"])))).message, /pass --instance/);
    assert.match((await rejection(runSetup(deps(p, ["chat", "--package", "pkg-nosetup", "--instance", "i"])))).message, /exports no setup/);
    assert.match((await rejection(runSetup(deps(p, ["chat", "--package", "pkg-gone", "--instance", "i"])))).message, /cannot import/);
    assert.match((await rejection(runSetup(deps(p, [])))).message, /usage/);
    assert.match((await rejection(runSetup(deps(p, ["chat", "--bot"])))).message, /needs a value/);
  });

  it("refuses to overwrite a settings file it cannot parse", async () => {
    const p = paths();
    await runSetup(deps(p, ["chat", "--package", "pkg-chat", "--instance", "i"]));
    await writeFile(p.configPath, `{ "instance": "${TOKEN}" `);
    assert.match((await rejection(runSetup(deps(p, ["chat"])))).message, /not a JSON object/);
    assert.equal(await readFile(p.configPath, "utf8"), `{ "instance": "${TOKEN}" `);
  });
});
