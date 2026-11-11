import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { obj, opt, str, int } from "@earendil-works/pi-schema";
import { definePivotExtension, definePivotExtensionDefinition } from "@pivot/extension-api";
import { CONFIG_EXIT_CODE, ConfigError, configPath, loadConsoleConfig, loadLiveConfig, loadPivotConfig } from "../src/config.ts";
import { CONFIG_PATH } from "../src/paths.ts";

const SECRET = "value-that-must-never-be-echoed-0123456789";
const dir = await mkdtemp(join(tmpdir(), "pivot-config-"));
after(() => rm(dir, { recursive: true, force: true }));

const noop = definePivotExtension({ kind: "watchdog", name: "noop", start: async () => {} });
const chat = definePivotExtensionDefinition({
  kind: "watchdog",
  settingsSchema: obj({ room: str(), limit: opt(int()) }),
  create: () => () => noop,
});

const packages: Record<string, unknown> = {
  "pkg-chat": { pivotExtension: chat },
  "pkg-no-export": { somethingElse: 1 },
  "pkg-secret": {
    pivotExtension: definePivotExtensionDefinition({ kind: "watchdog", settingsSchema: obj({ Api_Key: str() }), create: () => () => noop }),
  },
  "pkg-nested-secret": {
    pivotExtension: definePivotExtensionDefinition({
      kind: "watchdog",
      settingsSchema: obj({ auth: obj({ PASSWORD: str() }) }),
      create: () => () => noop,
    }),
  },
  "pkg-bad-definition": { pivotExtension: { kind: "storage" } },
};
const importPackage = async (specifier: string): Promise<unknown> => {
  if (!(specifier in packages)) throw Object.assign(new Error(`cannot find ${SECRET}`), { code: "ERR_MODULE_NOT_FOUND" });
  return packages[specifier];
};

let counter = 0;
async function write(content: unknown): Promise<string> {
  const path = join(dir, `config-${counter++}.json`);
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

const choice = { provider: "prov", model: "mod" };
const valid = (patch: object = {}) => ({
  version: 1,
  instance: "inst",
  models: { main: choice, executor: choice },
  extensions: { room: { package: "pkg-chat", settings: { room: "r1" } } },
  ...patch,
});

async function rejection(promise: Promise<unknown>): Promise<ConfigError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ConfigError, `a ConfigError, got ${String(error)}`);
    assert.ok(!error.message.includes(SECRET) && !String(error.stack).includes(SECRET), "no value from the file in the error");
    assert.equal(error.cause, undefined);
    return error;
  }
  assert.fail("expected a rejection");
}

test("exit code 78 is the configuration-error code", () => {
  assert.equal(CONFIG_EXIT_CODE, 78);
});

test("the path is PIVOT_CONFIG when set and CONFIG_PATH otherwise", () => {
  assert.equal(configPath({ PIVOT_CONFIG: "/x/y.json" }), "/x/y.json");
  assert.equal(configPath({}), CONFIG_PATH);
  assert.equal(configPath({ PIVOT_CONFIG: "" }), CONFIG_PATH);
  assert.ok(CONFIG_PATH.endsWith(join(".pivot", "bot", "config.json")));
});

test("loads from PIVOT_CONFIG and returns each entry with its validated settings", async () => {
  const path = await write({ $schema: "./config.schema.json", ...valid() });
  const loaded = await loadPivotConfig({ env: { PIVOT_CONFIG: path }, importPackage });
  assert.equal(loaded.path, path);
  assert.equal(loaded.instance, "inst");
  assert.equal(loaded.entries.length, 1);
  const [entry] = loaded.entries;
  assert.equal(entry?.entryId, "room");
  assert.equal(entry?.packageName, "pkg-chat");
  assert.equal(entry?.definition, chat);
  assert.deepEqual(entry?.settings, { room: "r1" });
  assert.deepEqual(loaded.models, { main: choice, executor: choice });
});

test("the models section is loaded with its thinking level", async () => {
  const path = await write(valid({ models: { main: choice, executor: choice, thinkingLevel: "high" } }));
  const loaded = await loadPivotConfig({ path, importPackage });
  assert.deepEqual(loaded.models, { main: choice, executor: choice, thinkingLevel: "high" });
});

test("models is required", async () => {
  const noModels = valid() as Record<string, unknown>;
  delete noModels.models;
  assert.match((await rejection(loadPivotConfig({ path: await write(noModels), importPackage }))).message, /models: missing/);
});

test("a settings file that still defines providers says they moved to Pi's models.json, naming no value", async () => {
  const provider = { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: SECRET, models: [{ id: "m1" }] };
  const path = await write(valid({ providers: { prov: provider } }));
  for (const load of [() => loadPivotConfig({ path, importPackage }), () => loadLiveConfig(path, {})]) {
    const error = await rejection(load());
    assert.equal(error.code, "invalid");
    assert.equal(error.message, `Settings file ${path} is invalid:\nproviders: model providers now come from Pi's models.json; delete this section`);
  }
});

test("a wrong model choice fails with its path", async () => {
  const badChoice = await write(valid({ models: { main: { provider: 5, model: "m" }, executor: choice, thinkingLevel: "loud" } }));
  const error = await rejection(loadPivotConfig({ path: badChoice, importPackage }));
  assert.match(error.message, /models\.main\.provider: /);
  assert.match(error.message, /models\.thinkingLevel: /);
});

test("a missing file tells the user to run setup", async () => {
  const error = await rejection(loadPivotConfig({ path: join(dir, "nope.json"), importPackage }));
  assert.equal(error.code, "missing");
  assert.match(error.message, /run setup/);
});

test("invalid JSON is reported without the parser's message", async () => {
  const error = await rejection(loadPivotConfig({ path: await write(`{ "instance": "${SECRET}" `), importPackage }));
  assert.equal(error.code, "malformed");
});

test("an unknown root key fails and names the key's path, but $schema is exempt", async () => {
  const error = await rejection(loadPivotConfig({ path: await write(valid({ extras: SECRET })), importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /extras: unknown field/);
});

test("a wrong version, a missing instance and a non-object extensions map fail with their paths", async () => {
  const wrongVersion = await rejection(loadPivotConfig({ path: await write(valid({ version: 2 })), importPackage }));
  assert.match(wrongVersion.message, /version: /);
  const noInstance = await rejection(loadPivotConfig({ path: await write({ version: 1, extensions: {} }), importPackage }));
  assert.match(noInstance.message, /instance: missing/);
  const badExtensions = await rejection(loadPivotConfig({ path: await write(valid({ extensions: [SECRET] })), importPackage }));
  assert.match(badExtensions.message, /extensions: /);
});

test("an entry without a package fails with its path", async () => {
  const path = await write(valid({ extensions: { room: { settings: {} } } }));
  const error = await rejection(loadPivotConfig({ path, importPackage }));
  assert.match(error.message, /extensions\.room\.package: missing/);
});

test("a package that cannot be imported fails with its path and no import error text", async () => {
  const path = await write(valid({ extensions: { room: { package: "pkg-gone", settings: {} } } }));
  const error = await rejection(loadPivotConfig({ path, importPackage }));
  assert.equal(error.code, "package");
  assert.match(error.message, /extensions\.room\.package: cannot import "pkg-gone"/);
});

test("a package without a pivotExtension export fails with its path", async () => {
  const path = await write(valid({ extensions: { room: { package: "pkg-no-export", settings: {} } } }));
  const error = await rejection(loadPivotConfig({ path, importPackage }));
  assert.equal(error.code, "package");
  assert.match(error.message, /extensions\.room\.package: "pkg-no-export" exports no pivotExtension/);
});

test("an export that is not an extension definition fails with its path", async () => {
  const path = await write(valid({ extensions: { room: { package: "pkg-bad-definition", settings: {} } } }));
  const error = await rejection(loadPivotConfig({ path, importPackage }));
  assert.equal(error.code, "definition");
  assert.match(error.message, /extensions\.room\.package: /);
});

test("settings that fail the extension's schema name the path and never the value", async () => {
  const wrongType = await write(valid({ extensions: { room: { package: "pkg-chat", settings: { room: 7, limit: SECRET } } } }));
  const error = await rejection(loadPivotConfig({ path: wrongType, importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /extensions\.room\.settings\.room: expected string/);
  assert.match(error.message, /extensions\.room\.settings\.limit: /);
});

test("an unknown settings key and a missing settings key fail with their paths", async () => {
  const unknown = await write(valid({ extensions: { room: { package: "pkg-chat", settings: { room: "r", [SECRET.slice(0, 5)]: SECRET } } } }));
  const unknownError = await rejection(loadPivotConfig({ path: unknown, importPackage }));
  assert.match(unknownError.message, /extensions\.room\.settings\.value: unknown field/);
  const missing = await write(valid({ extensions: { room: { package: "pkg-chat", settings: {} } } }));
  assert.match((await rejection(loadPivotConfig({ path: missing, importPackage }))).message, /extensions\.room\.settings\.room: missing/);
  const noSettings = await write(valid({ extensions: { room: { package: "pkg-chat" } } }));
  assert.match((await rejection(loadPivotConfig({ path: noSettings, importPackage }))).message, /extensions\.room\.settings: missing/);
});

test("a settings schema that declares a secret-shaped property is refused, at any depth and in any case", async () => {
  for (const name of ["pkg-secret", "pkg-nested-secret"]) {
    const path = await write(valid({ extensions: { room: { package: name, settings: {} } } }));
    const error = await rejection(loadPivotConfig({ path, importPackage }));
    assert.equal(error.code, "secret_property");
    assert.match(error.message, /extensions\.room\.settings: .*secret-shaped property/);
  }
});

test("the default importer resolves a real module and reports one that does not exist", async () => {
  const path = await write(valid({ extensions: { room: { package: "@pivot/no-such-extension-package", settings: {} } } }));
  const error = await rejection(loadPivotConfig({ path }));
  assert.equal(error.code, "package");
});

const executorDefinition = definePivotExtensionDefinition({ kind: "executor", settingsSchema: obj({}), create: () => { throw new Error("not built in a load test"); } });
packages["pkg-exec-a"] = { pivotExtension: executorDefinition };
packages["pkg-exec-b"] = { pivotExtension: executorDefinition };

test("several executor entries load with their own description and model, and the root names the default", async () => {
  const other = { provider: "prov", model: "mod-b" };
  const path = await write(
    valid({
      executors: { default: "writer" },
      extensions: {
        room: { package: "pkg-chat", settings: { room: "r1" } },
        coder: { package: "pkg-exec-a", settings: {}, description: "Codes in a repository." },
        writer: { package: "pkg-exec-b", settings: {}, model: other },
      },
    }),
  );
  const loaded = await loadPivotConfig({ env: { PIVOT_CONFIG: path }, importPackage });
  assert.equal(loaded.defaultExecutor, "writer");
  const byId = new Map(loaded.entries.map((entry) => [entry.entryId, entry]));
  assert.equal(byId.get("coder")?.description, "Codes in a repository.");
  assert.equal(byId.get("coder")?.model, undefined);
  assert.deepEqual(byId.get("writer")?.model, other);
  assert.equal(byId.get("room")?.description, undefined);
});

test("executors.builtin loads the built-in Executor's own settings, with codemode normalized to a boolean", async () => {
  const path = await write(
    valid({
      executors: {
        builtin: {
          model: { provider: "prov", model: "mod-b" },
          thinking: "high",
          maxTurns: 40,
          skills: { paths: ["~/.agents/skills"], include: ["verify-pivot"] },
          extensions: ["pivot.extra"],
          images: false,
          codemode: { enabled: true, inlineBudget: 0 },
        },
      },
    }),
  );
  const loaded = await loadPivotConfig({ env: { PIVOT_CONFIG: path }, importPackage });
  assert.deepEqual(loaded.builtin, {
    model: { provider: "prov", model: "mod-b" },
    thinking: "high",
    maxTurns: 40,
    skills: { paths: ["~/.agents/skills"], include: ["verify-pivot"] },
    extensions: ["pivot.extra"],
    images: false,
    codemode: true,
    codemodeInlineBudget: 0,
  });
});

test("executors.maxTurns is refused, naming the new place and the migration command", async () => {
  const error = await rejection(loadPivotConfig({ env: { PIVOT_CONFIG: await write(valid({ executors: { maxTurns: 40 } })) }, importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /executors\.maxTurns: moved under executors\.builtin/);
  assert.match(error.message, /npm run migrate/);
});

test("the old plugins key is refused, naming the new key and the migration command", async () => {
  const { extensions, ...rest } = valid();
  const error = await rejection(loadPivotConfig({ env: { PIVOT_CONFIG: await write({ ...rest, plugins: extensions }) }, importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /plugins: renamed to "extensions"/);
  assert.match(error.message, /npm run migrate -w @pivot\/host/);
});

test("an unknown key under executors.builtin is refused with its path, so a typo never silently does nothing", async () => {
  const error = await rejection(
    loadPivotConfig({ env: { PIVOT_CONFIG: await write(valid({ executors: { builtin: { maxTurn: 40 } } })) }, importPackage }),
  );
  assert.equal(error.code, "invalid");
  assert.match(error.message, /executors\.builtin\.maxTurn/);
});

test("without an executors section the built-in Executor stays the default", async () => {
  const path = await write(valid());
  assert.equal((await loadPivotConfig({ env: { PIVOT_CONFIG: path }, importPackage })).defaultExecutor, undefined);
});

test("executors.default must name an executor entry or the built-in Executor", async () => {
  const extensions = { room: { package: "pkg-chat", settings: { room: "r1" } }, coder: { package: "pkg-exec-a", settings: {} } };
  const builtin = await write(valid({ executors: { default: "builtin" }, extensions }));
  assert.equal((await loadPivotConfig({ env: { PIVOT_CONFIG: builtin }, importPackage })).defaultExecutor, "builtin");
  for (const name of ["nobody", "room"]) {
    const error = await rejection(loadPivotConfig({ env: { PIVOT_CONFIG: await write(valid({ executors: { default: name }, extensions })) }, importPackage }));
    assert.equal(error.code, "invalid");
    assert.match(error.message, /executors\.default: names no executor entry/);
  }
});

test("an entry cannot take the id of the built-in Executor, and only an executor entry takes a description or a model", async () => {
  const reserved = await rejection(
    loadPivotConfig({ env: { PIVOT_CONFIG: await write(valid({ extensions: { builtin: { package: "pkg-exec-a", settings: {} } } })) }, importPackage }),
  );
  assert.match(reserved.message, /extensions\.builtin: the id "builtin" is reserved for the built-in Executor/);

  const described = await rejection(
    loadPivotConfig({ env: { PIVOT_CONFIG: await write(valid({ extensions: { room: { package: "pkg-chat", settings: { room: "r1" }, description: "x" } } })) }, importPackage }),
  );
  assert.match(described.message, /extensions\.room: only an executor entry takes a description or a model/);
});

test("the operator server is on unless the file turns it off, and enabled must be a boolean", async () => {
  const env = async (patch: object) => ({ PIVOT_CONFIG: await write(valid(patch)) });
  assert.deepEqual((await loadPivotConfig({ env: await env({}), importPackage })).operator, { enabled: true });
  assert.deepEqual((await loadPivotConfig({ env: await env({ operator: {} }), importPackage })).operator, { enabled: true });
  assert.deepEqual((await loadPivotConfig({ env: await env({ operator: { enabled: false } }), importPackage })).operator, { enabled: false });
  const error = await rejection(loadPivotConfig({ env: await env({ operator: { enabled: "yes" } }), importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /operator\.enabled/);
});

test("the reply guard is on unless the file turns it off, and enabled must be a boolean", async () => {
  const env = async (patch: object) => ({ PIVOT_CONFIG: await write(valid(patch)) });
  assert.equal((await loadPivotConfig({ env: await env({}), importPackage })).main.replyGuard, true);
  assert.equal((await loadPivotConfig({ env: await env({ main: { replyGuard: {} } }), importPackage })).main.replyGuard, true);
  assert.equal((await loadPivotConfig({ env: await env({ main: { replyGuard: { enabled: false } } }), importPackage })).main.replyGuard, false);
  const error = await rejection(loadPivotConfig({ env: await env({ main: { replyGuard: { enabled: "yes" } } }), importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /main\.replyGuard\.enabled/);
});

test("prompts.projects defaults to empty and accepts a list of absolute paths", async () => {
  const noSection = await write(valid());
  assert.deepEqual((await loadPivotConfig({ path: noSection, importPackage })).prompts, { projects: [] });

  const withProjects = await write(valid({ prompts: { projects: ["/a/repo", "/b/repo"] } }));
  assert.deepEqual((await loadPivotConfig({ path: withProjects, importPackage })).prompts, { projects: ["/a/repo", "/b/repo"] });
});

test("the deprecated instructions section still loads as prompts.projects, and both together are refused", async () => {
  const legacy = await write(valid({ instructions: { projects: ["/a/repo"] } }));
  assert.deepEqual((await loadPivotConfig({ path: legacy, importPackage })).prompts, { projects: ["/a/repo"] });

  const both = await write(valid({ prompts: { projects: ["/a/repo"] }, instructions: { projects: ["/b/repo"] } }));
  const error = await rejection(loadPivotConfig({ path: both, importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /prompts: given together with the deprecated instructions/);
});

test("a relative prompts.projects entry is rejected, naming its index under the key that was used", async () => {
  const path = await write(valid({ prompts: { projects: ["/a/repo", "relative/repo"] } }));
  const error = await rejection(loadPivotConfig({ path, importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /prompts\.projects\.1: must be an absolute path/);

  const legacy = await write(valid({ instructions: { projects: ["relative/repo"] } }));
  assert.match((await rejection(loadPivotConfig({ path: legacy, importPackage }))).message, /instructions\.projects\.0: must be an absolute path/);
});

test("timeZone defaults to UTC, keeps an IANA name and rejects anything Intl does not know", async () => {
  assert.equal((await loadPivotConfig({ path: await write(valid()), importPackage })).timeZone, "UTC");
  assert.equal((await loadPivotConfig({ path: await write(valid({ timeZone: "Asia/Seoul" })), importPackage })).timeZone, "Asia/Seoul");
  const error = await rejection(loadPivotConfig({ path: await write(valid({ timeZone: "Mars/Olympus" })), importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /timeZone: not an IANA time zone name/);
});

test("instructions rejects an unknown key", async () => {
  const path = await write(valid({ instructions: { projects: [], extra: 1 } }));
  const error = await rejection(loadPivotConfig({ path, importPackage }));
  assert.match(error.message, /instructions\.extra: unknown field/);
});

test("runtime defaults to empty, accepts restartLimit and a partial compaction policy, and rejects bad values", async () => {
  assert.deepEqual((await loadPivotConfig({ path: await write(valid()), importPackage })).runtime, {});

  const set = { restartLimit: 3, compaction: { enabled: false, reserveTokens: 20000, backgroundTokens: 0 } };
  assert.deepEqual((await loadPivotConfig({ path: await write(valid({ runtime: set })), importPackage })).runtime, set);

  for (const [patch, pattern] of [
    [{ runtime: { restartLimit: 0 } }, /runtime\.restartLimit/],
    [{ runtime: { compaction: { reserveTokens: 0 } } }, /runtime\.compaction\.reserveTokens/],
    [{ runtime: { compaction: { enabled: "yes" } } }, /runtime\.compaction\.enabled/],
    [{ runtime: { stopWaitMs: 1 } }, /runtime\.stopWaitMs: unknown field/],
  ] as const) {
    const error = await rejection(loadPivotConfig({ path: await write(valid(patch)), importPackage }));
    assert.equal(error.code, "invalid");
    assert.match(error.message, pattern);
  }
});

test("without a console block, loadPivotConfig's result is unchanged and loadConsoleConfig returns the defaults", async () => {
  const path = await write(valid());
  const loaded = await loadPivotConfig({ path, importPackage });
  assert.equal("console" in loaded, false);
  assert.deepEqual(await loadConsoleConfig(path), { port: 4780, instance: "inst", tailscale: { enabled: false } });
});

test("a console block is read, with tailscale.allow carried through", async () => {
  const path = await write(valid({ console: { port: 5050, tailscale: { enabled: true, allow: ["alice@github"] } } }));
  assert.deepEqual(await loadConsoleConfig(path), { port: 5050, instance: "inst", tailscale: { enabled: true, allow: ["alice@github"] } });
});

test("loadConsoleConfig defaults to the console port when the file has no settings yet, naming the PIVOT_HOME directory as the instance", async () => {
  // config.json sits at <home>/bot/config.json; the fallback instance is <home>'s own basename.
  const path = join(dir, "no-such-home", "bot", "config.json");
  assert.deepEqual(await loadConsoleConfig(path), { port: 4780, instance: "no-such-home", tailscale: { enabled: false } });
});

test("bad console values fail naming the path, and an invalid file still fails loadPivotConfig too", async () => {
  for (const [patch, pattern] of [
    [{ console: { port: 0 } }, /console\.port: /],
    [{ console: { port: 70000 } }, /console\.port: /],
    [{ console: { tailscale: { allow: [] } } }, /console\.tailscale\.allow: /],
    [{ console: { unknown: 1 } }, /console\.unknown: unknown field/],
  ] as const) {
    const path = await write(valid(patch));
    const consoleError = await rejection(loadConsoleConfig(path));
    assert.equal(consoleError.code, "invalid");
    assert.match(consoleError.message, pattern);
    assert.match(consoleError.message, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal((await rejection(loadPivotConfig({ path, importPackage }))).code, "invalid");
  }
});
