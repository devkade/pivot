import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import fc from "fast-check";
import { checkTree, lex, type Rule } from "./check-deps.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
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
    assert.deepEqual(await rulesOf({ ...tree, "packages/host/src/cli/prompts-cli.ts": importing("@pivot/agent-skills") }), []);
    assert.deepEqual(await rulesOf({ ...tree, "packages/host/src/cli/prompts-cli.ts": importing("@pivot/coding-tools") }), ["B2"]);
    assert.deepEqual(await rulesOf({ ...tree, "packages/host/src/main-cli.ts": importing("@pivot/agent-skills") }), ["B2"]);
  });

  it("786b4805: B1 and B2 follow extension manifest names, including subpaths", async () => {
    await fc.assert(fc.asyncProperty(
      fc.nat(), fc.boolean(), fc.boolean(), fc.boolean(),
      async (id, listed, subpath, api) => {
        const name = `@sample/tool-${id}`;
        const spec = subpath ? `${name}/extras` : name;
        const files = {
          "packages/ordinary/package.json": JSON.stringify({ name: `${name}-helper` }),
          ...(listed ? { "extensions/fixture/package.json": JSON.stringify({ name }) } : {}),
          [`packages/${api ? "extension-api" : "core"}/src/names.ts`]: `export const name = "${spec}";\n`,
          "packages/host/src/loader.ts": `import "${spec}";\nimport "${name}-helper";\n`,
        };
        const { offenders } = await checkTree(await tree(files));
        assert.deepEqual(offenders.map(({ rule, spec }) => [rule, spec]).sort(), listed ? [["B1", spec], ["B2", spec]] : []);
      },
    ), { seed: 7864805, examples: [[0, true, true, false], [0, false, false, true]] });
  });

  it("786b4805: the prompts CLI exception is specific to its file and extension", async () => {
    await fc.assert(fc.asyncProperty(fc.nat(), fc.boolean(), fc.boolean(), async (id, promptsCli, skills) => {
      const other = `@sample/tool-${id}`;
      const spec = skills ? "@pivot/agent-skills" : other;
      // The exception is by path: `prompts-cli.ts` rides the CLI directory, so the fixture has to spell where it lives.
      const file = promptsCli ? "packages/host/src/cli/prompts-cli.ts" : `packages/host/src/cli-${id}.ts`;
      assert.deepEqual(await rulesOf({
        "extensions/skills/package.json": JSON.stringify({ name: "@pivot/agent-skills" }),
        "extensions/other/package.json": JSON.stringify({ name: other }),
        [file]: `import "${spec}";\n`,
      }), promptsCli && skills ? [] : ["B2"]);
    }), { seed: 7864806, examples: [[0, true, true], [0, true, false], [0, false, true]] });
  });

  it("B3: only workspace test files can import fast-check", async () => {
    const files = {
      "extensions/fixture/test/nested/ok.test.ts": 'import "fast-check";\n',
      "packages/extension-api/test/ok.test.ts": 'import "fast-check";\n',
      "extensions/fixture/src/not-a-test.test.ts": 'import "fast-check";\n',
      "extensions/fixture/test/kit.ts": 'import "fast-check";\n',
      "extensions/fixture/test/subpath.test.ts": 'import "fast-check/extra";\n',
    };
    const { offenders } = await checkTree(await tree(files));
    assert.deepEqual(offenders.map(({ file, rule }) => [file, rule]).sort(), [
      ["extensions/fixture/src/not-a-test.test.ts", "B3"],
      ["extensions/fixture/test/kit.ts", "B3"],
      ["extensions/fixture/test/subpath.test.ts", "B3"],
    ]);
  });

  it("B3: only messenger can parse outgoing Markdown with its pinned dependencies", async () => {
    for (const pkg of ["micromark", "micromark-extension-gfm-autolink-literal"]) {
      const source = `import "${pkg}";
`;
      assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/messenger/src/view.ts": source }), []);
      assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/view.ts": source }), ["B3"]);
    }
  });

  it("B3: only shared image preparation and its test may import Photon directly", async () => {
    const photon = 'import "@silvia-odwyer/photon/photon_rs.js";\n';
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/extension-api/src/prepare-image.ts": photon, "packages/extension-api/test/prepare-image.test.ts": photon }), []);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/extension-api/src/other.ts": photon }), ["B3"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "extensions/watchdog/src/prepare-image.ts": photon }), ["B3"]);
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

  it("B12: the shared update planner stays inside the supervisor boundary", async () => {
    const supervisor = { ...CLEAN, "packages/host/src/supervisor.ts": 'export { planUpdate } from "./update/plan.ts";\n' };
    assert.deepEqual(await rulesOf({ ...supervisor, "packages/host/src/update/plan.ts": 'import { configPath } from "../config.ts";\nexport { configPath };\n' }), ["B12"]);
    assert.deepEqual(await rulesOf({ ...CLEAN, "packages/host/src/supervisor.ts": 'export { x } from "./other/plan.ts";\n' }), ["B12"]);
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
      "extensions/other/src/index.ts": `import { defineTool } from "@earendil-works/pi-durable";\nexport const tool = defineTool({ name: "${name}" });\n`,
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

  it("B10: the e2e package, verification, scripts and .agents reach a package only by its public entries", async () => {
    const at = (path: string, body: string) => rulesOf({ ...CLEAN, [path]: body });
    assert.deepEqual(await at("packages/e2e/eval/a.ts", 'import { x } from "../../core/src/ids.ts";\nexport { x };\n'), ["B10"]);
    assert.deepEqual(await at("packages/e2e/test/a.ts", 'import { x } from "../../core/test/kit.ts";\nexport { x };\n'), ["B10"]);
    assert.deepEqual(await at("packages/e2e/test/a.ts", 'export const x = await import("../../host/src/config.ts");\n'), ["B10"]);
    assert.deepEqual(await at("verification/m/a.ts", 'export { x } from "../../packages/core/src/compaction.ts";\n'), ["B10"]);
    assert.deepEqual(await at("scripts/a.ts", 'import { x } from "../extensions/messenger/src/index.ts";\nexport { x };\n'), ["B10"]);
    assert.deepEqual(await at(".agents/skills/s/scripts/a.test.ts", 'import { x } from "../../../../packages/host/src/config.ts";\nexport { x };\n'), ["B10"]);
    assert.deepEqual(await at("packages/e2e/test/a.ts", 'import { x } from "@pivot/core/src/ids.ts";\nexport { x };\n'), ["B10"]);
    // The public entries, the package's own files, a data file, a path in a string and a comment are free.
    assert.deepEqual(await at("packages/e2e/test/a.ts", 'import { x } from "@pivot/core/testing";\nimport { y } from "@pivot/host";\nimport { z } from "./b.ts";\nexport { x, y, z };\n'), []);
    assert.deepEqual(await at("packages/e2e/test/a.ts", 'import { x } from "../src/kit.ts";\nexport { x };\n'), []);
    assert.deepEqual(await at("scripts/a.ts", 'import pkg from "../packages/core/package.json" with { type: "json" };\nexport { pkg };\n'), []);
    assert.deepEqual(await at("scripts/a.ts", 'export const fixture = \'import { x } from "../../core/src/runtime.ts";\';\n// import { y } from "../packages/core/src/ids.ts";\n'), []);
  });
});

// The console page's layers: a shell over a part over the state (packages/console/src).
const PAGE = "packages/console/src";
const PAGE_CLEAN = {
  ...CLEAN,
  [`${PAGE}/main.tsx`]: 'import { Desktop } from "./shells/desktop.tsx";\nimport { createClient } from "./state/client.ts";\nvoid Desktop; void createClient({ fetch });\n',
  [`${PAGE}/state/client.ts`]: 'import { x } from "./store.ts";\nexport const createClient = ({ fetch }) => ({ request: (p) => fetch(p), x });\n',
  [`${PAGE}/state/store.ts`]: "export const x = 1;\n",
  [`${PAGE}/lib/hooks.ts`]: 'import react from "react";\nimport { x } from "../state/store.ts";\nimport { Console } from "./console.tsx";\nexport const useX = () => [react, x, Console];\n',
  [`${PAGE}/lib/console.tsx`]: "export const Console = 1;\n",
  [`${PAGE}/parts/composer.tsx`]: 'import react from "react";\nimport { useX } from "../lib/hooks.ts";\nimport { x } from "../state/store.ts";\nimport { el } from "./transcript.tsx";\nexport const Composer = () => [react, useX, x, el];\n',
  [`${PAGE}/parts/transcript.tsx`]: "export const el = 1;\n",
  [`${PAGE}/shells/desktop.tsx`]: '// a shell never calls fetch( itself\nimport { Composer } from "../parts/composer.tsx";\nexport const Desktop = () => Composer;\n',
};

// A wrong-way import beside the right-way one closes a cycle, which B16 reports too; these fixtures assert only the layering.
const layersOf = async (files: Record<string, string>): Promise<Rule[]> => (await rulesOf(files)).filter((rule) => rule === "B18");

describe("B18: the console page's layers", () => {
  it("a page whose shells sit over parts over the state passes, comments naming fetch included", async () => {
    assert.deepEqual(await rulesOf(PAGE_CLEAN), []);
  });

  it("a part that imports a shell fails, by a relative path or a climbing one", async () => {
    assert.deepEqual(await layersOf({ ...PAGE_CLEAN, [`${PAGE}/parts/composer.tsx`]: 'import { Desktop } from "../shells/desktop.tsx";\nexport const Composer = () => Desktop;\n' }), ["B18"]);
    assert.deepEqual(await layersOf({ ...PAGE_CLEAN, [`${PAGE}/parts/composer.tsx`]: 'import { Desktop } from "../parts/../shells/desktop.tsx";\nexport const Composer = () => Desktop;\n' }), ["B18"]);
  });

  it("a shell that calls fetch, opens an EventSource or any other network primitive itself fails", async () => {
    for (const call of ["fetch(\"/api/say\")", "new EventSource(\"/api/follow\")", "new XMLHttpRequest()", "new WebSocket(\"ws://x\")", "navigator.sendBeacon(\"/x\")", "window.fetch (\"/api/tickets\")"]) {
      assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${PAGE}/shells/phone.tsx`]: `export const Phone = () => ${call};\n` }), ["B18"], call);
    }
  });

  it("the state layer imports nothing but the state layer", async () => {
    assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${PAGE}/state/store.ts`]: 'import { el } from "../parts/transcript.tsx";\nexport const x = el;\n' }), ["B18"]);
  });

  it("lib imports only the state and itself", async () => {
    for (const spec of ["../parts/transcript.tsx", "../main.tsx"]) {
      assert.deepEqual(await layersOf({ ...PAGE_CLEAN, [`${PAGE}/lib/hooks.ts`]: `import { y } from "${spec}";\nexport const useX = () => y;\n` }), ["B18"], spec);
    }
  });

  it("the state layer imports no lib, by a relative path or a climbing one", async () => {
    assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${PAGE}/state/store.ts`]: 'import { Console } from "../lib/console.tsx";\nexport const x = Console;\n' }), ["B18"]);
    assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${PAGE}/state/store.ts`]: 'import { Console } from "../state/../lib/console.tsx";\nexport const x = Console;\n' }), ["B18"]);
  });

  it("a part or a shell that imports a file beside src/ fails: lib is where what they share lives", async () => {
    assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${PAGE}/parts/transcript.tsx`]: 'import { cx } from "../cx.ts";\nexport const el = cx;\n' }), ["B18"]);
    assert.deepEqual(await rulesOf({ ...PAGE_CLEAN, [`${PAGE}/shells/desktop.tsx`]: 'import { cx } from "../cx.ts";\nexport const Desktop = cx;\n' }), ["B18"]);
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
  "packages/core/src/b.ts": 'export const b = "b";\nexport type T = string;\n',
};
const TYPE_CYCLE = { ...CYCLE_CLEAN, "packages/core/src/b.ts": 'import type { T } from "./a.ts";\nexport const b = "b";\nexport type T = string;\n' };

describe("B16: no import cycle, runtime or type-only, past the baseline", () => {
  it("a two-module value cycle fails, on both files", async () => {
    const rules = await rulesOf({
      ...CYCLE_CLEAN,
      "packages/core/src/b.ts": 'import { a } from "./a.ts";\nexport const b = a;\n',
    });
    assert.deepEqual(rules, ["B16", "B16"]);
  });

  it("a type-only cycle fails too, since it still ties its files together", async () => {
    assert.deepEqual(await rulesOf(TYPE_CYCLE), ["B16", "B16"]);
  });

  it("a cycle among .tsx files fails too: the console's parts are components", async () => {
    const tsx = {
      ...CLEAN,
      "packages/console/src/parts/a.tsx": 'import type { Props } from "./b.tsx";\nexport const A = (p: Props) => p;\n',
      "packages/console/src/parts/b.tsx": 'import { A } from "./a.tsx";\nexport type Props = object;\nexport const B = A;\n',
    };
    assert.deepEqual(await rulesOf(tsx), ["B16", "B16"]);
  });

  it("a type-only cycle the baseline counts passes; one more file in it fails", async () => {
    const baseline = (counts: Record<string, number>): string => JSON.stringify({ "import-cycles": counts });
    const counted = { ...TYPE_CYCLE, "scripts/checks/check-deps.baseline.json": baseline({ "packages/core/src/a.ts": 1, "packages/core/src/b.ts": 1 }) };
    assert.deepEqual(await rulesOf(counted), []);
    assert.deepEqual(
      await rulesOf({ ...counted, "packages/core/src/c.ts": 'import type { T } from "./a.ts";\nexport type U = T;\n', "packages/core/src/a.ts": 'import { b } from "./b.ts";\nimport type { U } from "./c.ts";\nexport const a = (): string => b;\nexport type V = U;\n' }),
      ["B16", "B16"],
    );
  });

  it("a baseline entry the tree no longer needs fails, so the slack cannot be spent again", async () => {
    const stale = { "packages/core/src/a.ts": 'export const a = 1;\n', "scripts/checks/check-deps.baseline.json": JSON.stringify({ "import-cycles": { "packages/core/src/a.ts": 1 } }) };
    assert.deepEqual(await rulesOf(stale), ["B16"]);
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

  it("the real tree has no runtime cycle, and no core file is in a type-only one", async () => {
    const { offenders } = await checkTree(repoRoot);
    assert.deepEqual(offenders.filter((o) => o.rule === "B16"), []);
    const baseline = JSON.parse(await readFile(join(repoRoot, "scripts", "checks", "check-deps.baseline.json"), "utf8")) as { "import-cycles": Record<string, number> };
    assert.deepEqual(Object.keys(baseline["import-cycles"]).filter((file) => file.startsWith("packages/core/")), []);
  });

  it("4a54e34e: exported subpaths close a cycle only when their targets form a ring", async () => {
    await fc.assert(fc.asyncProperty(fc.uniqueArray(fc.nat(), { minLength: 2, maxLength: 6 }), fc.boolean(), async (ids, closed) => {
      const modules = ids.map((id) => ({
        dir: `packages/kit-${id}`, name: `@pivot/kit-${id}`, subpath: `feature/entry-${id}`, source: `src/feature-${id}.ts`,
      }));
      const files: Record<string, string> = {};
      for (const [i, { dir, name, subpath, source }] of modules.entries()) {
        const next = modules[(i + 1) % modules.length]!;
        const spec = i === modules.length - 1 && !closed ? next.name : `${next.name}/${next.subpath}`;
        files[`${dir}/package.json`] = JSON.stringify({ name, exports: { ".": "./src/index.ts", [`./${subpath}`]: `./${source}` } });
        files[`${dir}/src/index.ts`] = "export const root = 1;\n";
        files[`${dir}/${source}`] = `import "${spec}";\n`;
      }
      const { offenders } = await checkTree(await tree(files));
      const expected = closed ? modules.map(({ dir, source }) => ["B16", `${dir}/${source}`]).sort() : [];
      assert.deepEqual(offenders.map(({ rule, file }) => [rule, file]).sort(), expected);
    }), { seed: 45434, examples: [[[0, 1], true], [[0, 1], false]] });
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
