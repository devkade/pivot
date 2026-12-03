import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { obj, str } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, PersonError, type CheckResult } from "@pivot/extension-api";
import { checkConfig } from "../src/check-config.ts";
import { CONFIG_EXIT_CODE } from "../src/config.ts";
import { runScript } from "./person-kit.ts";

const SECRET = "check-config-secret-that-must-never-be-printed";
const dir = await mkdtemp(join(tmpdir(), "pivot-check-config-"));
after(() => rm(dir, { recursive: true, force: true }));

let built = 0;
const never = () => {
  built += 1;
  throw new Error("an offline check builds no extension");
};

function packages(chatCheck: (settings: { room: string }) => Promise<readonly CheckResult[]>): Record<string, unknown> {
  return {
    "pkg-chat": { pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({ room: str() }), create: never, check: chatCheck }) },
    "pkg-exec": { pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({}), create: never }) },
  };
}
const importFrom = (table: Record<string, unknown>) => async (specifier: string) => {
  if (!(specifier in table)) throw new Error(`cannot find ${specifier}`);
  return table[specifier];
};
const passing = async (settings: { room: string }): Promise<readonly CheckResult[]> => [{ ok: true, message: `settings.room: ${settings.room.length} characters, as expected` }];

const choice = { provider: "prov", model: "mod" };
// Pi's models.json and auth.json of each deployment: the provider is Pi's, its key a login in Pi's auth.json.
const piModels = { providers: { prov: { baseUrl: "http://localhost:1", api: "openai-completions", models: [{ id: "mod" }] } } };
const validConfig = (patch: object = {}) => ({
  version: 1,
  instance: "inst",
  models: { main: choice, executor: choice },
  // `provides` is declared here so check-config can count executor entries without building anything (the offline
  // check never calls `create`; `provides` is plain settings data, independent of it).
  extensions: { chat: { package: "pkg-chat", settings: { room: "r1" } }, exec: { package: "pkg-exec", settings: {}, provides: ["executor"] } },
  ...patch,
});

let counter = 0;
async function deployment(options: { config?: unknown; auth?: unknown; models?: string } = {}) {
  const base = join(dir, `d${counter++}`);
  await mkdir(join(base, "bot"), { recursive: true });
  await mkdir(join(base, "agent"), { recursive: true });
  await mkdir(join(base, "pi"), { recursive: true });
  const configPath = join(base, "bot", "config.json");
  const pi = { authPath: join(base, "pi", "auth.json"), modelsPath: join(base, "pi", "models.json") };
  await writeFile(configPath, typeof options.config === "string" ? options.config : JSON.stringify(options.config ?? validConfig()));
  await writeFile(pi.modelsPath, options.models ?? JSON.stringify(piModels));
  await writeFile(pi.authPath, JSON.stringify(options.auth ?? { prov: { type: "api_key", key: SECRET } }), { mode: 0o600 });
  return { configPath, pi, agentDir: join(base, "agent"), botDir: join(base, "bot") };
}

const failed = (lines: readonly { ok: boolean; text: string }[]) => lines.filter((line) => !line.ok).map((line) => line.text);

test("check-config: a valid deployment passes every check, builds no extension and prints no secret", async () => {
  const paths = await deployment();
  const lines = await checkConfig({ ...paths, importPackage: importFrom(packages(passing)) });
  assert.deepEqual(failed(lines), []);
  assert.deepEqual(
    lines.map((line) => line.text),
    [
      `${paths.configPath}: valid (8 extension entries)`,
      "pi: model registry loaded (built-in providers, Pi's models.json and Pi's logins)",
      "prompts: no bot/AGENTS.md, agent/AGENTS.md or project AGENTS.md found",
      "models: main and executor resolve to a provider Pi knows, a defined model and a credential",
      "executors: 1 executor entry; new Tickets run on the built-in Executor",
      "extensions.chat.settings: valid for pkg-chat",
      "extensions.chat.settings.room: 2 characters, as expected",
      "extensions.exec.settings: valid for pkg-exec",
      "extensions.tool-bash.settings: valid for @pivot/coding-tools",
      "extensions.tool-read.settings: valid for @pivot/coding-tools",
      "extensions.tool-write.settings: valid for @pivot/coding-tools",
      "extensions.tool-edit.settings: valid for @pivot/coding-tools",
      "extensions.tool-codemode.settings: valid for @pivot/coding-tools",
      "extensions.skills.settings: valid for @pivot/agent-skills",
    ],
  );
  assert.equal(built, 0);
  assert.ok(!JSON.stringify(lines).includes(SECRET));
});

test("check-config: reports each prompt file it finds, by its path within the home, with its character count, and no content", async () => {
  const paths = await deployment();
  await writeFile(join(paths.botDir, "AGENTS.md"), "be kind");
  await writeFile(join(paths.agentDir, "AGENTS.md"), "write clean code");
  const lines = await checkConfig({ ...paths, importPackage: importFrom(packages(passing)) });
  assert.deepEqual(failed(lines), []);
  assert.ok(lines.some((line) => line.text === "prompts: bot/AGENTS.md 7 chars"));
  assert.ok(lines.some((line) => line.text === "prompts: agent/AGENTS.md 16 chars"));
  assert.ok(!JSON.stringify(lines).includes("be kind"), "the file's content never appears");
});

test("check-config: a prompt file over the character cap fails, naming the file and the cap, and builds no extension", async () => {
  const paths = await deployment();
  await writeFile(join(paths.botDir, "AGENTS.md"), "x".repeat(16_001));
  const lines = await checkConfig({ ...paths, importPackage: importFrom(packages(passing)) });
  assert.equal(failed(lines).length, 1);
  assert.match(failed(lines)[0]!, /AGENTS\.md is 16001 characters, over the 16000 character cap/);
});

// Layout issue 02: an offline check is the first place a person sees the old layout.
test("check-config: a home of the old layout fails one line naming the migration command", async () => {
  const paths = await deployment();
  await writeFile(join(paths.botDir, "SOUL.md"), "be kind");
  const lines = await checkConfig({ ...paths, importPackage: importFrom(packages(passing)) });
  assert.equal(failed(lines).length, 1);
  assert.match(failed(lines)[0]!, /old layout/);
  assert.match(failed(lines)[0]!, /npm run migrate/);
  assert.ok(!JSON.stringify(lines).includes("be kind"), "the file's content never appears");
});

test("check-config: an extension's failing check, a throwing check and a person error each fail one named line", async () => {
  const paths = await deployment();
  const failing = await checkConfig({ ...paths, importPackage: importFrom(packages(async () => [{ ok: false, message: "settings.room: not what the machine has" }])) });
  assert.deepEqual(failed(failing), ["extensions.chat.settings.room: not what the machine has"]);

  const throwing = await checkConfig({ ...paths, importPackage: importFrom(packages(async () => Promise.reject(new Error(`leaks ${SECRET}`)))) });
  assert.deepEqual(failed(throwing), ["extensions.chat: the extension's check failed (Error)"]);

  const personFailure = await checkConfig({ ...paths, importPackage: importFrom(packages(async () => Promise.reject(new PersonError("fix the store")))) });
  assert.deepEqual(failed(personFailure), ["extensions.chat: the extension's check failed (fix the store)"]);
  for (const lines of [failing, throwing, personFailure]) assert.ok(!JSON.stringify(lines).includes(SECRET));
});

test("check-config: a models.json Pi cannot load fails one line without quoting it, and skips the model check", async () => {
  const broken = await deployment({ models: `{ "providers": { "prov": { "apiKey": "${SECRET}" ` });
  const lines = await checkConfig({ ...broken, importPackage: importFrom(packages(passing)) });
  assert.deepEqual(failed(lines), [`Pi's models.json (${broken.pi.modelsPath}) could not be loaded; run pi to see why`]);
  assert.ok(!lines.some((line) => line.text.startsWith("models:")));
  assert.ok(!JSON.stringify(lines).includes(SECRET));
});

test("check-config: Pivot's own auth.json from before Pi's logins is named as unread, never read", async () => {
  const paths = await deployment();
  await writeFile(join(paths.botDir, "auth.json"), JSON.stringify({ prov: { type: "api_key", key: SECRET } }), { mode: 0o600 });
  const lines = await checkConfig({ ...paths, importPackage: importFrom(packages(passing)) });
  assert.deepEqual(failed(lines), []);
  assert.ok(lines.some((line) => line.ok && line.text === `${join(paths.botDir, "auth.json")}: no longer read (model logins are Pi's); delete it`));
  assert.ok(!JSON.stringify(lines).includes(SECRET));
});

test("check-config: an unknown provider and a missing credential are reported per settings path", async () => {
  const unknown = await deployment({ config: validConfig({ models: { main: { provider: "nope", model: "mod" }, executor: choice } }) });
  assert.deepEqual(failed(await checkConfig({ ...unknown, importPackage: importFrom(packages(passing)) })), [
    "models.main.provider: Pi knows no provider with this id (pi-ai's built-in providers and Pi's models.json)",
  ]);

  const noKey = await deployment({ auth: {} });
  assert.deepEqual(failed(await checkConfig({ ...noKey, importPackage: importFrom(packages(passing)) })), [
    "models.main.provider: the chosen provider has no credential in Pi; log in with pi (/login) or give it an apiKey in Pi's models.json",
    "models.executor.provider: the chosen provider has no credential in Pi; log in with pi (/login) or give it an apiKey in Pi's models.json",
  ]);
});

test("check-config: a broken settings file fails once, and a deployment without a messenger is valid", async () => {
  const broken = await deployment({ config: `{ "version": 1, "instance": "${SECRET}` });
  const lines = await checkConfig({ ...broken, importPackage: importFrom(packages(passing)) });
  assert.deepEqual(failed(lines), [`Settings file ${broken.configPath} is not valid JSON`]);
  assert.equal(lines.length, 2, "only Pi's registry is still checked");

  const noMessenger = await deployment({ config: validConfig({ extensions: { exec: { package: "pkg-exec", settings: {} } } }) });
  assert.deepEqual(failed(await checkConfig({ ...noMessenger, importPackage: importFrom(packages(passing)) })), []);

  const badSettings = await deployment({ config: validConfig({ extensions: { chat: { package: "pkg-chat", settings: { room: 5 } }, exec: { package: "pkg-exec", settings: {} } } }) });
  const invalid = failed(await checkConfig({ ...badSettings, importPackage: importFrom(packages(passing)) }));
  assert.equal(invalid.length, 1);
  assert.match(invalid[0]!, /^extensions\.chat\.settings/);
});

test("check-config: an enabled entry of a deprecated package passes with one warning line naming the entry; a disabled one has none", async () => {
  const table = {
    ...packages(passing),
    "pkg-old": { pivotExtension: definePivotExtensionDefinition({ settingsSchema: obj({}), create: never, deprecated: "use pkg-new instead." }) },
  };
  const enabled = await deployment({ config: validConfig({ extensions: { old: { package: "pkg-old", settings: {} } } }) });
  const lines = await checkConfig({ ...enabled, importPackage: importFrom(table) });
  assert.deepEqual(failed(lines), [], "a deprecation never fails the check");
  assert.deepEqual(
    lines.filter((line) => line.warning === true).map((line) => line.text),
    ["extensions.old: pkg-old is deprecated: use pkg-new instead."],
  );
  assert.equal(lines.at(-1)?.text, "extensions.old: pkg-old is deprecated: use pkg-new instead.", "printed after the entries' own lines");

  const disabled = await deployment({ config: validConfig({ extensions: { old: { package: "pkg-old", settings: {}, enabled: false } } }) });
  assert.ok(!(await checkConfig({ ...disabled, importPackage: importFrom(table) })).some((line) => line.warning === true));

  const current = await deployment();
  assert.ok(!(await checkConfig({ ...current, importPackage: importFrom(packages(passing)) })).some((line) => line.warning === true));
});

const cliScript = fileURLToPath(new URL("../src/check-config-cli.ts", import.meta.url));

test("check-config: the command, with the real messenger package, checks the bot against agent-messenger's store", async () => {
  const home = join(dir, "cli-home");
  const store = join(dir, "cli-store");
  await mkdir(join(home, ".pivot", "bot"), { recursive: true });
  await mkdir(store, { recursive: true });
  const config = validConfig({
    extensions: {
      discord: { package: "@pivot/extension-messenger", settings: { botId: "B1", guildId: "G1", channelId: "C1" } },
    },
  });
  await writeFile(join(home, ".pivot", "bot", "config.json"), JSON.stringify(config));
  // Pi's own files under the test HOME: the command opens Pi's registry from its defaults.
  await mkdir(join(home, ".pi", "agent"), { recursive: true });
  await writeFile(join(home, ".pi", "agent", "models.json"), JSON.stringify(piModels));
  await writeFile(join(home, ".pi", "agent", "auth.json"), JSON.stringify({ prov: { type: "api_key", key: SECRET } }), { mode: 0o600 });
  const register = (bots: object) =>
    writeFile(join(store, "discordbot-credentials.json"), JSON.stringify({ current: null, bots, current_server: null, servers: {} }), { mode: 0o600 });
  const env = { HOME: home, AGENT_MESSENGER_CONFIG_DIR: store };

  await register({ B1: { bot_id: "B1", bot_name: "bot", token: SECRET } });
  const ok = await runScript(cliScript, env);
  assert.equal(ok.code, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^ok {3}extensions\.discord\.settings\.botId: the bot is registered with agent-messenger$/m);
  // The messenger is deprecated (console only): the command says so on a WARN line and still exits 0.
  assert.match(ok.stdout, /^WARN extensions\.discord: @pivot\/extension-messenger is deprecated: use the console instead; /m);
  assert.ok(!(ok.stdout + ok.stderr).includes(SECRET));

  await register({});
  const bad = await runScript(cliScript, env);
  assert.equal(bad.code, CONFIG_EXIT_CODE);
  assert.match(bad.stdout, /^FAIL extensions\.discord\.settings\.botId: the bot is not registered with agent-messenger; register it with: agent-discordbot auth set <token>$/m);
  assert.ok(!(bad.stdout + bad.stderr).includes(SECRET));
});

test("check-config: an executor entry's own model is checked like the models section", async () => {
  const stray = await deployment({
    config: validConfig({ extensions: { exec: { package: "pkg-exec", settings: {}, model: { provider: "nope", model: "m" }, provides: ["executor"] } }, executors: { default: "exec" } }),
  });
  const lines = await checkConfig({ ...stray, importPackage: importFrom(packages(passing)) });
  assert.deepEqual(failed(lines), ["extensions.exec.model.provider: Pi knows no provider with this id (pi-ai's built-in providers and Pi's models.json)"]);
  assert.ok(lines.some((line) => line.ok && line.text === "executors: 1 executor entry; new Tickets run on extensions.exec"));

  const plain = await deployment({ config: validConfig() });
  assert.ok((await checkConfig({ ...plain, importPackage: importFrom(packages(passing)) })).some((line) => line.ok && line.text === "executors: 1 executor entry; new Tickets run on the built-in Executor"));
});
