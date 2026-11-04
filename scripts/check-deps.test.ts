import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import { checkTree, lex, type Rule } from "./check-deps.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(join(tmpdir(), "pivot-check-deps-"));
after(() => rm(temp, { recursive: true, force: true }));

let counter = 0;
async function tree(files: Record<string, string>): Promise<string> {
  const root = join(temp, `root-${counter++}`);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

async function rulesOf(files: Record<string, string>): Promise<Rule[]> {
  return (await checkTree(await tree(files))).offenders.map((o) => o.rule);
}

const CLEAN = {
  "packages/core/src/a.ts": 'import { threadKey } from "@pivot/plugin-sdk";\nexport const a = threadKey;\n',
  "packages/plugin-sdk/src/index.ts": 'export const PLUGIN_SDK_PACKAGE_NAME = "@pivot/plugin-sdk";\n',
  "packages/host/src/main.ts": 'import { a } from "@pivot/core";\nexport { a };\nconst load = (name: string) => import(name);\nvoid load;\n',
  "plugins/messenger/src/index.ts": 'import { threadKey } from "@pivot/plugin-sdk";\nimport "agent-messenger";\nexport const discordKey = threadKey("discord:1");\n',
};

describe("check:deps on the real tree", () => {
  it("passes", async () => {
    const { offenders, scanned } = await checkTree(repoRoot);
    assert.deepEqual(offenders, []);
    assert.ok(scanned > 50);
  });
});

describe("check:deps rules, each with a violating fixture", () => {
  it("a clean fixture passes, so the fixtures below fail for their own rule", async () => {
    assert.deepEqual(await rulesOf(CLEAN), []);
  });

  it("B1: core and the SDK name no plugin package, in an import or in a string", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": 'import { x } from "@pivot/plugin-messenger";\nexport { x };\n' }), ["B1"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/plugin-sdk/src/b.ts": 'export const NAME = "@pivot/plugin-watchdog";\n' }), ["B1"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": "export const n = `@pivot/plugin-${'x'}`;\n" }), ["B1"]);
  });

  it("B2: the host imports no plugin package by name, statically or with a literal dynamic import", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'import { m } from "@pivot/plugin-messenger";\nexport { m };\n' }), ["B2"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const m = import("@pivot/plugin-watchdog");\n' }), ["B2"]);
  });

  it("B3: a plugin imports only the SDK and host packages", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/watchdog/src/b.ts": 'import x from "left-pad";\nexport { x };\n' }), ["B3"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/watchdog/src/b.ts": 'import { a } from "@pivot/core";\nexport { a };\n' }), ["B3"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/watchdog/src/b.ts": 'export { y } from "../../messenger/src/index.ts";\n' }), ["B3"]);
  });

  it("B4: no 17-20 digit literal in src, number or string, but test support and tests are free", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/messenger/src/b.ts": "export const id = 12345678901234567;\n" }), ["B4"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const id = "12345678901234567890";\n' }), ["B4"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/plugin-sdk/src/testing/b.ts": "export const id = 12345678901234567;\n" }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/messenger/test/b.ts": "export const id = 12345678901234567;\n" }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/messenger/src/b.ts": "export const id = 1234567890123456;\n" }), []);
  });

  it("B5: no platform word in host, core or SDK code, but comments may use it", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const DISCORD_X = 1;\n' }), ["B5"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": 'export const kind = "slack";\n' }), ["B5"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/plugin-sdk/src/b.ts": "export const telegramKey = 1;\n" }), ["B5"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": "// Discord and Slack are named only in the messenger plugin\n/* telegram */\nexport const ok = 1;\n" }), []);
  });

  it("B6: no instance set to a string literal in src, but an empty initial value and tests are free", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const s = { plugin: "p", instance: "prod" };\n' }), ["B6"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/watchdog/src/b.ts": "export const s = { instance: `main` };\n" }), ["B6"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": 'export const s = { instance: "" };\n' }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/watchdog/src/b.ts": "export const f = (instance: string) => ({ instance });\n" }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "plugins/watchdog/test/b.ts": 'export const s = { instance: "main" };\n' }), []);
  });

  it("B7: the host uses no string literal as an auth.json key or a provider id", async () => {
    const host = (body: string) => rulesOf({ ...CLEAN, "packages/host/src/b.ts": body });
    assert.deepEqual(await host('export const t = (store: { read(n: string): string }) => store.read("bot");\n'), ["B7"]);
    assert.deepEqual(await host('export const t = (credentials: { modify(n: string): void }) => credentials.modify("bot");\n'), ["B7"]);
    assert.deepEqual(await host('export const t = (models: { getAuth(n: string): void }) => models.getAuth("some-provider");\n'), ["B7"]);
    assert.deepEqual(await host('export const t = (models: { getModel(p: string, m: string): void }) => models.getModel("some-provider", m);\n'), ["B7"]);
    assert.deepEqual(await host('export const ref = { provider: "some-provider", modelId: "m" };\n'), ["B7"]);
    assert.deepEqual(await host("export const p = createProvider({ id: 'some-provider', auth });\n"), ["B7"]);
    assert.deepEqual(await host("export const t = (store: { read(n: string): string }, name: string) => store.read(name);\n"), []);
    assert.deepEqual(await host("export const ref = (choice: { provider: string; model: string }) => ({ provider: choice.provider, modelId: choice.model });\n"), []);
    assert.deepEqual(await host('export const source = "auth.json"; // store.read("bot") in a comment is not code\n'), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/test/b.ts": 'export const ref = { provider: "some-provider" };\n' }), []);
  });
});

describe("check:deps lexer", () => {
  it("blanks comments without moving anything and keeps strings and regex literals", () => {
    const src = 'const a = "x // not a comment"; // gone\nconst r = /["\']\\/\\d+[/]/g; /* gone */ const b = `t ${1 / 2}`;\n';
    const { code, strings } = lex(src);
    assert.equal(code.length, src.length);
    assert.ok(code.includes("not a comment") && !code.includes("gone"));
    assert.ok(code.includes("[/]/g"));
    assert.deepEqual(strings.map((s) => s.value), ["x // not a comment", "t ${1 / 2}"]);
  });
});
