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
  "packages/core/src/a.ts": 'import { threadKey } from "@pivot/extension-api";\nexport const a = threadKey;\n',
  "packages/extension-api/src/index.ts": 'export const EXTENSION_SDK_PACKAGE_NAME = "@pivot/extension-api";\n',
  "packages/host/src/main.ts": 'import { a } from "@pivot/core";\nexport { a };\nconst load = (name: string) => import(name);\nvoid load;\n',
  "extensions/messenger/src/index.ts": 'import { threadKey } from "@pivot/extension-api";\nimport "agent-messenger";\nexport const discordKey = threadKey("discord:1");\n',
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

  it("B1: core and the extension API name no extension package, in an import or in a string", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": 'import { x } from "@pivot/extension-messenger";\nexport { x };\n' }), ["B1"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/extension-api/src/b.ts": 'export const NAME = "@pivot/extension-watchdog";\n' }), ["B1"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": "export const n = `@pivot/extension-${'x'}`;\n" }), ["B1"]);
  });

  it("B2: the host imports no extension package by name, statically or with a literal dynamic import", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'import { m } from "@pivot/extension-messenger";\nexport { m };\n' }), ["B2"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const m = import("@pivot/extension-watchdog");\n' }), ["B2"]);
  });

  it("B1, B2: an extension is known by its package name under extensions/, not only by the @pivot/extension- prefix", async () => {
    const skills = { ...CLEAN, "extensions/agent-skills/package.json": '{ "name": "@pivot/agent-skills" }\n' };
    assert.deepEqual(await rulesOf({ ...skills, "packages/host/src/b.ts": 'import { loadSkills } from "@pivot/agent-skills";\nexport { loadSkills };\n' }), ["B2"]);
    assert.deepEqual(await rulesOf({ ...skills, "packages/host/src/b.ts": 'export const m = import("@pivot/agent-skills/testing");\n' }), ["B2"]);
    assert.deepEqual(await rulesOf({ ...skills, "packages/core/src/b.ts": 'export const NAME = "@pivot/agent-skills";\n' }), ["B1"]);
    assert.deepEqual(await rulesOf({ ...skills, "packages/host/src/b.ts": 'import { x } from "@pivot/agent-skills-helper";\nexport { x };\n' }), []);
  });

  it("B2: prompts-cli.ts may import @pivot/agent-skills and no other extension; no other host file may import it", async () => {
    const tree = {
      ...CLEAN,
      "extensions/agent-skills/package.json": '{ "name": "@pivot/agent-skills" }\n',
      "extensions/coding-tools/package.json": '{ "name": "@pivot/coding-tools" }\n',
    };
    const importing = (pkg: string) => `import { x } from "${pkg}";\nexport { x };\n`;
    assert.deepEqual(await rulesOf({ ...tree, "packages/host/src/prompts-cli.ts": importing("@pivot/agent-skills") }), []);
    assert.deepEqual(await rulesOf({ ...tree, "packages/host/src/prompts-cli.ts": importing("@pivot/coding-tools") }), ["B2"]);
    assert.deepEqual(await rulesOf({ ...tree, "packages/host/src/main-cli.ts": importing("@pivot/agent-skills") }), ["B2"]);
  });

  it("B3: an extension imports only the extension API and host packages", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/b.ts": 'import x from "left-pad";\nexport { x };\n' }), ["B3"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/b.ts": 'import { a } from "@pivot/core";\nexport { a };\n' }), ["B3"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/b.ts": 'export { y } from "../../messenger/src/index.ts";\n' }), ["B3"]);
  });

  it("B3': only the one storage module (packages/host/src/storage.ts) may open pivot.sqlite", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/storage.ts": 'import { DatabaseSync } from "node:sqlite";\nexport { DatabaseSync };\n' }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'import { DatabaseSync } from "node:sqlite";\nexport { DatabaseSync };\n' }), ["B3'"]);
    assert.deepEqual(
      await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";\nexport { openNodeSqliteStorage };\n' }),
      ["B3'"],
    );
  });

  it("B11: the literal \"operator\" as a source id lives only in packages/core/src/migrate-identity.ts", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/migrate-identity.ts": 'export const LEGACY = "operator";\n' }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const SOURCE = "operator";\n' }), ["B11"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const HOME = "operator:home";\n' }), [], "a longer string is not the literal \"operator\"");
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": "// the operator's own file\nexport const ok = 1;\n" }), [], "a comment is not a string literal");
  });

  it("B12: supervisor.ts and supervisor-protocol.ts import only node:* and each other", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/supervisor.ts": 'import { x } from "node:fs";\nimport { y } from "./supervisor-protocol.ts";\nexport { x, y };\n' }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/supervisor.ts": 'import { configPath } from "./config.ts";\nexport { configPath };\n' }), ["B12"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/supervisor-protocol.ts": 'import { a } from "@pivot/core";\nexport { a };\n' }), ["B12"]);
  });

  it("B13: a period tool's name is reserved to the core; retry_ticket is not one of them", async () => {
    const extension = (name: string) => ({
      ...CLEAN,
      "extensions/other/package.json": JSON.stringify({ name: "@pivot/extension-other" }),
      "extensions/other/src/index.ts": `import { defineTool } from "@pivot/agent-kit";\nexport const pivotExtension = defineTool({ name: "${name}", scope: "executor", create: () => undefined });\n`,
    });
    assert.deepEqual(await rulesOf(extension("create_ticket")), ["B13"]);
    assert.deepEqual(await rulesOf(extension("report")), ["B13"]);
    assert.deepEqual(await rulesOf(extension("retry_ticket")), [], "retry_ticket is deleted, not reserved");
    assert.deepEqual(await rulesOf(extension("bash")), []);
  });

  it("B14: the /webhooks/ prefix is spelled only in packages/host/src/server/webhooks.ts", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/server/webhooks.ts": 'export const PREFIX = "/webhooks/";\n' }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const PREFIX = "/webhooks/";\n' }), ["B14"]);
  });

  it("B4: no 17-20 digit literal in src, number or string, but test support and tests are free", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/messenger/src/b.ts": "export const id = 12345678901234567;\n" }), ["B4"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const id = "12345678901234567890";\n' }), ["B4"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/extension-api/src/testing/b.ts": "export const id = 12345678901234567;\n" }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/messenger/test/b.ts": "export const id = 12345678901234567;\n" }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/messenger/src/b.ts": "export const id = 1234567890123456;\n" }), []);
  });

  it("B5: no platform word in host, core or extension-API code, but comments may use it", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const DISCORD_X = 1;\n' }), ["B5"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": 'export const kind = "slack";\n' }), ["B5"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/extension-api/src/b.ts": "export const telegramKey = 1;\n" }), ["B5"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": "// Discord and Slack are named only in the messenger extension\n/* telegram */\nexport const ok = 1;\n" }), []);
  });

  it("B6: no instance set to a string literal in src, but an empty initial value and tests are free", async () => {
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/b.ts": 'export const s = { extension: "p", instance: "prod" };\n' }), ["B6"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/b.ts": "export const s = { instance: `main` };\n" }), ["B6"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": 'export const s = { instance: "" };\n' }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/b.ts": "export const f = (instance: string) => ({ instance });\n" }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/test/b.ts": 'export const s = { instance: "main" };\n' }), []);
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

  it("B9: only the core defines document families, opens a transaction doc or commits through the Harness", async () => {
    const host = (body: string) => rulesOf({ ...CLEAN, "packages/host/src/b.ts": body });
    assert.deepEqual(await host('import { defineDocFamily } from "@earendil-works/pi-durable";\nexport const F = defineDocFamily({});\n'), ["B9", "B9"]);
    assert.deepEqual(await host("export const F = defineDoc({ kind: 'x' });\n"), ["B9"]);
    assert.deepEqual(await host("export const f = (tx: { doc(d: unknown): unknown }) => tx.doc(D);\n"), ["B9"]);
    assert.deepEqual(await host("export const f = (harness: { commit(fn: unknown): void }) => harness.commit(() => {});\n"), ["B9"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/b.ts": "export const f = (self: { harness: { commit(fn: unknown): void } }) => self.harness.commit(() => {});\n" }), ["B9"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/extension-api/src/b.ts": "export const F = defineDoc({});\n" }), ["B9"]);
    // The core's document module is off limits by import, from the host (also B10), the extension API (also B3) and extensions (also B3).
    assert.deepEqual(await host('import { TriggerDoc } from "@pivot/core/src/docs.ts";\nexport { TriggerDoc };\n'), ["B10", "B9"]);
    assert.deepEqual(await host('import { TriggerDoc } from "../../core/src/docs.ts";\nexport { TriggerDoc };\n'), ["B10", "B9"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/b.ts": 'import { TriggerDoc } from "../../../packages/core/src/docs.ts";\nexport { TriggerDoc };\n' }), ["B3", "B9"]);
    // The core itself, tests, test support, comments and a plain `commit` or `doc` name are free.
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/core/src/b.ts": "export const F = defineDoc({});\nexport const f = (tx: { doc(d: unknown): unknown }, harness: { commit(fn: unknown): void }) => (tx.doc(F), harness.commit(() => {}));\n" }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/test/b.ts": "export const F = defineDoc({});\n" }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/extension-api/src/testing/b.ts": "export const f = (harness: { commit(fn: unknown): void }) => harness.commit(() => {});\n" }), []);
    assert.deepEqual(await host("// defineDoc and harness.commit( are the core's alone\nexport const f = (git: { commit(): void }) => git.commit();\n"), []);
  });

  it("B10: the host imports only the core's public entry, never a subpath or a relative path into the core", async () => {
    const host = (body: string) => rulesOf({ ...CLEAN, "packages/host/src/b.ts": body });
    assert.deepEqual(await host('import { startCore } from "@pivot/core/src/index.ts";\nexport { startCore };\n'), ["B10"]);
    assert.deepEqual(await host('export { x } from "@pivot/core/src/runtime.ts";\n'), ["B10"]);
    assert.deepEqual(await host('import { x } from "../../core/src/runtime.ts";\nexport { x };\n'), ["B10"]);
    assert.deepEqual(await host('export const x = import("../../core/src/index.ts");\n'), ["B10"]);
    assert.deepEqual(await host('import { x } from "@pivot/core";\nimport { y } from "./sibling.ts";\nexport { x, y };\n'), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/test/b.ts": 'import { x } from "../../core/src/runtime.ts";\nexport { x };\n' }), []);
  });

  it("B15: @pivot/tool-<name> defines the tool <name>, and nothing else is checked for it", async () => {
    const toolPackage = (manifestName: string, body: string) => ({
      ...CLEAN,
      "extensions/tool-bash/package.json": JSON.stringify({ name: manifestName }),
      "extensions/tool-bash/src/index.ts": body,
    });
    const defines = (name: string) => `import { defineTool } from "@pivot/agent-kit";\nexport const pivotExtension = defineTool({ name: "${name}", scope: "executor", create: () => undefined });\n`;
    assert.deepEqual(await rulesOf(toolPackage("@pivot/tool-bash", defines("bash"))), []);
    assert.deepEqual(await rulesOf(toolPackage("@pivot/tool-bash", defines("shell"))), ["B15"]);
    assert.deepEqual(await rulesOf(toolPackage("@pivot/tool-bash", 'export const pivotExtension = undefined;\n')), ["B15"]);
    assert.deepEqual(await rulesOf(toolPackage("@pivot/tool-bash", `// defineTool({ name: "shell" })\n${defines("bash")}`)), [], "a comment is not a definition");
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/other/package.json": JSON.stringify({ name: "@pivot/extension-other" }) }), [], "only tool packages carry the promise");
  });
});

// The console page's layers: a shell over a part over the state (static/app.js).
const STATIC = "packages/host/src/server/static";
const PAGE_CLEAN = {
  ...CLEAN,
  [`${STATIC}/app.js`]: 'import { mountDesktop } from "./shells/desktop.js";\nimport { createClient } from "./state/client.js";\nvoid mountDesktop; void createClient({ fetch });\n',
  [`${STATIC}/state/client.js`]: 'import { x } from "./store.js";\nexport const createClient = ({ fetch }) => ({ request: (p) => fetch(p), x });\n',
  [`${STATIC}/state/store.js`]: "export const x = 1;\n",
  [`${STATIC}/parts/composer.js`]: 'import { x } from "../state/store.js";\nimport { el } from "./transcript.js";\nexport const mountComposer = () => [x, el];\n',
  [`${STATIC}/parts/transcript.js`]: "export const el = 1;\n",
  [`${STATIC}/shells/desktop.js`]: '// a shell never calls fetch( itself\nimport { mountComposer } from "../parts/composer.js";\nexport const mountDesktop = (root, ctx) => mountComposer(root, ctx);\n',
};

describe("B18: the console page's layers", () => {
  it("a page whose shells sit over parts over the state passes, comments naming fetch included", async () => {
    assert.deepEqual(await rulesOf(PAGE_CLEAN), []);
  });

  it("a part that imports a shell fails, by a relative path or a climbing one", async () => {
    assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${STATIC}/parts/composer.js`]: 'import { mountDesktop } from "../shells/desktop.js";\nexport const mountComposer = () => mountDesktop;\n' }), ["B18"]);
    assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${STATIC}/parts/composer.js`]: 'import { mountDesktop } from "../parts/../shells/desktop.js";\nexport const mountComposer = () => mountDesktop;\n' }), ["B18"]);
  });

  it("a shell that calls fetch, opens an EventSource or any other network primitive itself fails", async () => {
    for (const call of ["fetch(\"/api/say\")", "new EventSource(\"/api/follow\")", "new XMLHttpRequest()", "new WebSocket(\"ws://x\")", "navigator.sendBeacon(\"/x\")", "window.fetch (\"/api/tickets\")"]) {
      assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${STATIC}/shells/phone.js`]: `export const mountPhone = () => ${call};\n` }), ["B18"], call);
    }
  });

  it("the state layer imports nothing but the state layer", async () => {
    assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${STATIC}/state/store.js`]: 'import { el } from "../parts/transcript.js";\nexport const x = el;\n' }), ["B18"]);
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

const CYCLE_CLEAN = {
  "packages/core/src/a.ts": 'import { b } from "./b.ts";\nexport const a = (): string => b;\n',
  "packages/core/src/b.ts": 'import type { T } from "./a.ts";\nexport const b = "b";\nexport type T = string;\n',
};

describe("B16: no runtime import cycle over value imports", () => {
  it("a two-module value cycle fails, on both files", async () => {
    const rules = await rulesOf({
      ...CYCLE_CLEAN,
      "packages/core/src/b.ts": 'import { a } from "./a.ts";\nexport const b = a;\n',
    });
    assert.deepEqual(rules, ["B16", "B16"]);
  });

  it("a type-only cycle passes, since it vanishes at runtime", async () => {
    assert.deepEqual(await rulesOf(CYCLE_CLEAN), []);
  });

  it("a three-module cycle fails, and a cross-package cycle fails", async () => {
    assert.deepEqual(
      await rulesOf({
        ...CYCLE_CLEAN,
        "extensions/watchdog/src/x.ts": 'import { y } from "./y.ts";\nexport const x = y;\n',
        "extensions/watchdog/src/y.ts": 'import { z } from "./z.ts";\nexport const y = z;\n',
        "extensions/watchdog/src/z.ts": 'import { x } from "./x.ts";\nexport const z = x;\n',
      }),
      ["B16", "B16", "B16"],
    );
  });

  it("a cycle through a package's exported subpath fails too", async () => {
    assert.deepEqual(
      await rulesOf({
        ...CYCLE_CLEAN,
        "packages/kit/package.json": JSON.stringify({ name: "@pivot/kit", exports: { ".": "./src/index.ts", "./testing": "./src/testing.ts" } }),
        "packages/kit/src/index.ts": 'export const kit = 1;\n',
        "packages/kit/src/testing.ts": 'import { user } from "@pivot/user";\nexport const fake = user;\n',
        "packages/user/package.json": JSON.stringify({ name: "@pivot/user" }),
        "packages/user/src/index.ts": 'import { fake } from "@pivot/kit/testing";\nexport const user = fake;\n',
      }),
      ["B16", "B16"],
    );
  });

  it("a self-import is no cycle", async () => {
    assert.deepEqual(await rulesOf({ ...CYCLE_CLEAN, "packages/core/src/c.ts": 'import "./c.ts";\nexport const c = 1;\n' }), []);
  });

  it("the real tree has no runtime cycle", async () => {
    const { offenders } = await checkTree(repoRoot);
    assert.deepEqual(offenders.filter((o) => o.rule === "B16"), []);
  });
});

const OWNED = {
  ...CLEAN,
  "packages/extension-api/src/executor.ts": 'export type ThinkingLevel = "off" | "high";\nexport interface Assignment {\n  readonly ticketId: string;\n}\n',
  "packages/host/src/config.ts": "export const CONFIG_EXIT_CODE = 78;\n",
};

describe("B17: a canonical module owns the names it exports", () => {
  it("fails a top-level type, interface or const of an owned name in another package, at its line", async () => {
    const { offenders } = await checkTree(
      await tree({ ...OWNED, "extensions/watchdog/src/x.ts": "export const x = 1;\n\nexport interface Assignment {\n  readonly id: string;\n}\n" }),
    );
    assert.deepEqual(offenders.map((o) => [o.rule, o.file, o.line]), [["B17", "extensions/watchdog/src/x.ts", 3]]);
    assert.deepEqual(await rulesOf({ ...OWNED, "packages/core/src/x.ts": "const CONFIG_EXIT_CODE = 1;\nexport const x = CONFIG_EXIT_CODE;\n" }), ["B17"]);
  });

  it("passes the owner itself, a local inside a function, a comment, and an allowed copy", async () => {
    assert.deepEqual(await rulesOf(OWNED), []);
    assert.deepEqual(await rulesOf({ ...OWNED, "packages/core/src/x.ts": "export function f(): number {\n  const CONFIG_EXIT_CODE = 1;\n  return CONFIG_EXIT_CODE;\n}\n" }), []);
    assert.deepEqual(await rulesOf({ ...OWNED, "packages/core/src/x.ts": "// type ThinkingLevel = string;\nexport const x = 1;\n" }), []);
    assert.deepEqual(await rulesOf({ ...OWNED, "packages/host/src/supervisor.ts": "const CONFIG_EXIT_CODE = 78;\nexport const code = CONFIG_EXIT_CODE;\n" }), []);
  });

  it("fails an allowed copy whose file no longer declares it, so the allowance list only shrinks", async () => {
    assert.deepEqual(await rulesOf({ ...OWNED, "packages/host/src/supervisor.ts": "export const code = 78;\n" }), ["B17"]);
  });

  it("fails an allowed copy whose owner no longer exports the name", async () => {
    assert.deepEqual(
      await rulesOf({ ...OWNED, "packages/host/src/config.ts": "export const CONFIG_VERSION = 1;\n", "packages/host/src/supervisor.ts": "const CONFIG_EXIT_CODE = 78;\nexport const code = CONFIG_EXIT_CODE;\n" }),
      ["B17"],
    );
  });

  it("fails a name two canonical modules both export, at the second", async () => {
    const { offenders } = await checkTree(await tree({ ...OWNED, "packages/extension-api/src/thread.ts": "export interface Assignment {\n  readonly id: string;\n}\n" }));
    assert.deepEqual(offenders.map((o) => [o.rule, o.file]), [["B17", "packages/extension-api/src/thread.ts"]]);
  });
});
