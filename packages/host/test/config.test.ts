import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { obj, opt, str, int } from "@earendil-works/pi-schema";
import { definePivotExtension, definePivotExtensionDefinition } from "@pivot/extension-api";
import { CONFIG_EXIT_CODE, configPath, loadLiveConfig, loadPivotConfig, systemTimeZone } from "../src/config.ts";
import { ConfigError } from "../src/config-error.ts";
import { CONFIG_PATH } from "../src/paths.ts";

const SECRET = "value-that-must-never-be-echoed-0123456789";
const dir = await mkdtemp(join(tmpdir(), "pivot-config-"));
after(() => rm(dir, { recursive: true, force: true }));

const noop = definePivotExtension({ kind: "watchdog", name: "noop", start: async () => {} });
const chat = definePivotExtensionDefinition({
  settingsSchema: obj({ room: str(), limit: opt(int()) }),
  create: () => ({ watchdog: () => noop }),
});

const packages: Record<string, unknown> = {
  "pkg-chat": { pivotExtension: chat },
  "pkg-no-export": { somethingElse: 1 },
  "pkg-secret": {
    pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({ Api_Key: str() }), create: () => ({ watchdog: () => noop }) }),
  },
  "pkg-nested-secret": {
    pivotExtension: definePivotExtensionDefinition({
      settingsSchema: obj({ auth: obj({ PASSWORD: str() }) }),
      create: () => ({ watchdog: () => noop }),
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
  assert.deepEqual(loaded.entries.map((e) => e.entryId), ["room", "tool-bash", "tool-read", "tool-write", "tool-edit", "tool-codemode", "skills", "reply-policy"], "the file's entry, then the host's own default agent entries");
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

// The Executor's own level replaces the shared one for its Tickets; a file that names none loads exactly as before.
test("the Executor's model may name a thinking level of its own", async () => {
  const withLevel = await write(valid({ models: { main: choice, executor: { ...choice, thinkingLevel: "xhigh" } } }));
  assert.deepEqual((await loadPivotConfig({ path: withLevel, importPackage })).models, { main: choice, executor: { ...choice, thinkingLevel: "xhigh" } });
  assert.equal((await loadPivotConfig({ path: await write(valid()), importPackage })).models.executor.thinkingLevel, undefined);
});

test("an Executor thinking level outside Pi's set fails with its path", async () => {
  const path = await write(valid({ models: { main: choice, executor: { ...choice, thinkingLevel: "loud" } } }));
  assert.match((await rejection(loadPivotConfig({ path, importPackage }))).message, /models\.executor\.thinkingLevel: /);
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

// The instance may name the language every Report is written in; a file that names none loads exactly as before.
test("reportLanguage is carried, and absent when the file names none", async () => {
  const named = await loadPivotConfig({ path: await write(valid({ reportLanguage: "ko" })), importPackage });
  assert.equal(named.reportLanguage, "ko");
  assert.equal((await loadPivotConfig({ path: await write(valid()), importPackage })).reportLanguage, undefined);
});

// `input.mode`: how a person's own message reaches a turn that is already going. Absent is `queue`, what Pivot did before
// the key existed, and it is one of the two keys a reload applies without a restart.
test("input.mode is carried with queue as its default, is live, and refuses any other word", async () => {
  assert.deepEqual((await loadPivotConfig({ path: await write(valid()), importPackage })).input, { mode: "queue" });
  const steered = await write(valid({ input: { mode: "steer" } }));
  assert.deepEqual((await loadPivotConfig({ path: steered, importPackage })).input, { mode: "steer" });
  assert.deepEqual((await loadLiveConfig(steered, {})).input, { mode: "steer" }, "a reload reads it");
  assert.deepEqual((await loadLiveConfig(await write(valid({ input: { mode: "steer" } })), valid({ input: { mode: "steer" } }))).restartKeys, [], "and applies it without a restart");
  const error = await rejection(loadPivotConfig({ path: await write(valid({ input: { mode: "join" } })), importPackage }));
  assert.match(error.message, /input\.mode: /);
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

const executorDefinition = definePivotExtensionDefinition({ settingsSchema: obj({}), create: () => { throw new Error("not built in a load test"); } });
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
  assert.match(error.message, /pnpm --filter @pivot\/host run migrate/);
});

test("the old plugins key is refused, naming the new key and the migration command", async () => {
  const { extensions, ...rest } = valid();
  const error = await rejection(loadPivotConfig({ env: { PIVOT_CONFIG: await write({ ...rest, plugins: extensions }) }, importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /plugins: renamed to "extensions"/);
  assert.match(error.message, /pnpm --filter @pivot\/host run migrate/);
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
  // "room" (a messenger entry) names no executor entry too, but that can only be told once the package is built,
  // so it moved to compose.test.ts ("only an executor entry takes a description or a model" lives there now as well).
  const error = await rejection(loadPivotConfig({ env: { PIVOT_CONFIG: await write(valid({ executors: { default: "nobody" }, extensions })) }, importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /executors\.default: names no executor entry/);
});

test("an entry cannot take the id of the built-in Executor", async () => {
  const reserved = await rejection(
    loadPivotConfig({ env: { PIVOT_CONFIG: await write(valid({ extensions: { builtin: { package: "pkg-exec-a", settings: {} } } })) }, importPackage }),
  );
  assert.match(reserved.message, /extensions\.builtin: the id "builtin" is reserved for the built-in Executor/);
});

test("operator and console are unknown keys: the socket and the console process are gone (structure 11)", async () => {
  const env = async (patch: object) => ({ PIVOT_CONFIG: await write(valid(patch)) });
  assert.equal("operator" in (await loadPivotConfig({ env: await env({}), importPackage })), false);
  for (const patch of [{ operator: { enabled: false } }, { console: { port: 5050 } }]) {
    const error = await rejection(loadPivotConfig({ env: await env(patch), importPackage }));
    assert.equal(error.code, "invalid");
    assert.match(error.message, /unknown field/);
  }
});

test("server.tailscale is off by default, and with it on the public port defaults to 4780 so the tailnet URL is stable", async () => {
  const env = async (patch: object) => ({ PIVOT_CONFIG: await write(valid(patch)) });
  const off = (await loadPivotConfig({ env: await env({}), importPackage })).server;
  assert.equal(off.tailscale, undefined);
  assert.equal(off.port, undefined, "without the tailnet the port stays ephemeral");

  const on = (await loadPivotConfig({ env: await env({ server: { tailscale: { enabled: true } } }), importPackage })).server;
  assert.deepEqual(on.tailscale, { enabled: true });
  assert.equal(on.port, 4780);

  const pinned = (await loadPivotConfig({ env: await env({ server: { port: 5050, tailscale: { enabled: true, allow: ["alice@example.com"] } } }), importPackage })).server;
  assert.equal(pinned.port, 5050, "a pinned port wins over the default");
  assert.deepEqual(pinned.tailscale, { enabled: true, allow: ["alice@example.com"] });

  const declaredOff = (await loadPivotConfig({ env: await env({ server: { tailscale: { enabled: false } } }), importPackage })).server;
  assert.deepEqual(declaredOff.tailscale, { enabled: false });
  assert.equal(declaredOff.port, undefined);

  const unknown = await rejection(loadPivotConfig({ env: await env({ server: { tailscale: { allowed: [] } } }), importPackage }));
  assert.match(unknown.message, /unknown field/);
});

test("main.replyGuard is refused, naming the migration command, and a file without it loads", async () => {
  const env = async (patch: object) => ({ PIVOT_CONFIG: await write(valid(patch)) });
  assert.deepEqual((await loadPivotConfig({ env: await env({}), importPackage })).main, { codemode: false, loopRounds: 0 });
  for (const patch of [{ main: { replyGuard: {} } }, { main: { replyGuard: { enabled: false } } }]) {
    const error = await rejection(loadPivotConfig({ env: await env(patch), importPackage }));
    assert.equal(error.code, "invalid");
    assert.match(error.message, /main\.replyGuard: removed/);
    assert.match(error.message, /pnpm --filter @pivot\/host run migrate --settings-only/);
  }
});

// #140: the loop stop is opt-in; a count, never negative.
test("main.loopRounds defaults to 0 (off), takes a count to turn the loop stop on, and refuses a negative count", async () => {
  const env = async (patch: object) => ({ PIVOT_CONFIG: await write(valid(patch)) });
  assert.equal((await loadPivotConfig({ env: await env({}), importPackage })).main.loopRounds, 0);
  assert.equal((await loadPivotConfig({ env: await env({ main: { loopRounds: 3 } }), importPackage })).main.loopRounds, 3);
  assert.equal((await loadPivotConfig({ env: await env({ main: { loopRounds: 5 } }), importPackage })).main.loopRounds, 5);
  const error = await rejection(loadPivotConfig({ env: await env({ main: { loopRounds: -1 } }), importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /main\.loopRounds/);
});

test("the removed prompts and instructions keys stop the load and name the migration", async () => {
  for (const [file, key] of [[valid({ prompts: { projects: ["/a/repo"] } }), "prompts"], [valid({ instructions: { projects: ["/a/repo"] } }), "instructions"]] as const) {
    const error = await rejection(loadPivotConfig({ path: await write(file), importPackage }));
    assert.equal(error.code, "invalid");
    assert.match(error.message, new RegExp(`${key}: removed; a ticket names its repository as a workspace .*--settings-only`));
  }
});

test("timeZone defaults to the machine's zone, keeps an IANA name and rejects anything Intl does not know", async () => {
  assert.equal((await loadPivotConfig({ path: await write(valid()), importPackage })).timeZone, systemTimeZone());
  assert.equal((await loadPivotConfig({ path: await write(valid({ timeZone: "UTC" })), importPackage })).timeZone, "UTC", "UTC stays reachable by name");
  assert.equal((await loadPivotConfig({ path: await write(valid({ timeZone: "Asia/Seoul" })), importPackage })).timeZone, "Asia/Seoul");
  const error = await rejection(loadPivotConfig({ path: await write(valid({ timeZone: "Mars/Olympus" })), importPackage }));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /timeZone: not an IANA time zone name/);
});

test("an unset timeZone follows the OS zone the process runs in", async () => {
  const before = process.env.TZ;
  try {
    for (const zone of ["America/New_York", "Asia/Seoul", "UTC"]) {
      // Node re-reads the zone when TZ is assigned, as the OS setting reaches a freshly started host.
      process.env.TZ = zone;
      assert.equal(systemTimeZone(), zone);
      assert.equal((await loadPivotConfig({ path: await write(valid()), importPackage })).timeZone, zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("logs.maxBytes and logs.keep are accepted as positive whole numbers and refused otherwise", async () => {
  await loadPivotConfig({ path: await write(valid({ logs: { maxBytes: 1048576, keep: 3 } })), importPackage });
  for (const bad of [{ maxBytes: 0 }, { keep: 0 }, { keep: "5" }, { size: 1 }]) {
    const error = await rejection(loadPivotConfig({ path: await write(valid({ logs: bad })), importPackage }));
    assert.match(error.message, /logs\./);
  }
});

test("telemetry.retentionDays is optional, a whole number of days of at least one", async () => {
  assert.deepEqual((await loadPivotConfig({ path: await write(valid()), importPackage })).telemetry, {});
  assert.deepEqual((await loadPivotConfig({ path: await write(valid({ telemetry: { retentionDays: 30 } })), importPackage })).telemetry, { retentionDays: 30 });
  for (const bad of [0, 1, 1.5, "90"]) {
    const error = await rejection(loadPivotConfig({ path: await write(valid({ telemetry: { retentionDays: bad } })), importPackage }));
    assert.match(error.message, /telemetry\.retentionDays/);
  }
});

test("the loaded config carries the file exactly as this load parsed it", async () => {
  const path = await write(valid({ timeZone: "UTC" }));
  const loaded = await loadPivotConfig({ path, importPackage });
  assert.deepEqual(loaded.root, JSON.parse(await readFile(path, "utf8")));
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

// `backgroundPercent` says where background compaction starts as a share of Main's model window, which a person can keep
// across a change of model; `backgroundTokens` says the same thing in a number that cannot. One of them, so a file never
// holds two settings that disagree quietly.
test("runtime.compaction takes a percent of the window or a token count, never both", async () => {
  const set = { compaction: { backgroundPercent: 80 } };
  assert.deepEqual((await loadPivotConfig({ path: await write(valid({ runtime: set })), importPackage })).runtime, set);
  const both = await rejection(loadPivotConfig({ path: await write(valid({ runtime: { compaction: { backgroundPercent: 80, backgroundTokens: 383616 } } })), importPackage }));
  assert.equal(both.code, "invalid");
  assert.match(both.message, /runtime\.compaction: set backgroundPercent or backgroundTokens, not both/);
  for (const bad of [0, 100, -1, 1.5, "80"]) {
    const error = await rejection(loadPivotConfig({ path: await write(valid({ runtime: { compaction: { backgroundPercent: bad } } })), importPackage }));
    assert.equal(error.code, "invalid");
    assert.match(error.message, /runtime\.compaction\.backgroundPercent/);
  }
});


test("update.check is on by default and turns the checkout's update check off without touching anything else", async () => {
  const env = async (patch: object) => ({ PIVOT_CONFIG: await write(valid(patch)) });
  const on = await loadPivotConfig({ env: await env({}), importPackage });
  assert.deepEqual(on.update, { check: true, channel: "auto" }, "the channel follows the installation's form unless named");
  const declaredOn = await loadPivotConfig({ env: await env({ update: { check: true } }), importPackage });
  assert.deepEqual(declaredOn.update, on.update, "naming the default changes nothing");
  assert.deepEqual(declaredOn.root, { ...on.root, update: { check: true } }, "and no other key of the file moved");
  const off = await loadPivotConfig({ env: await env({ update: { check: false } }), importPackage });
  assert.deepEqual(off.update, { check: false, channel: "auto" });
  const pinned = await loadPivotConfig({ env: await env({ update: { channel: "main" } }), importPackage });
  assert.equal(pinned.update.channel, "main", "a person can follow main from a checkout");
  const badChannel = await rejection(loadPivotConfig({ env: await env({ update: { channel: "release" } }), importPackage }));
  assert.equal(badChannel.code, "invalid");
  assert.match(badChannel.message, /update\.channel/);
  const unknown = await rejection(loadPivotConfig({ env: await env({ update: { check: "yes" } }), importPackage }));
  assert.equal(unknown.code, "invalid");
  assert.match(unknown.message, /update\.check/);
});
