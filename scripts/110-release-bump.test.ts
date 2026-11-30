// Exercises the release bump CLI against an isolated npm workspace with a real lockfile.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { rootManifest, workspaceManifest } from "./release-fixture.ts";

const SCRIPT = ".agents/skills/release-tag/scripts/release-bump.sh";
const ROOT = JSON.parse(rootManifest("0.0.0"));
const manifest = (version: string, core = version): string =>
  `${JSON.stringify({ ...ROOT, version, dependencies: { "@pivot/core": core } }, null, 2)}\n`;
const CORE = workspaceManifest("@pivot/core", "0.0.0");
const LOCK = `${JSON.stringify({
  name: "pivot",
  version: "0.0.0",
  lockfileVersion: 3,
  packages: {
    "": { name: "pivot", version: "0.0.0", workspaces: ["packages/*"], dependencies: { "@pivot/core": "0.0.0" } },
    "node_modules/@pivot/core": { resolved: "packages/core", link: true },
    "packages/core": { name: "@pivot/core", version: "0.0.0" },
  },
}, null, 2)}\n`;

function fixture(t: TestContext, files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "pivot-release-bump-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, SCRIPT);
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL(`../${SCRIPT}`, import.meta.url), script);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function bump(root: string, ...args: string[]) {
  return spawnSync("bash", [join(root, SCRIPT), "1.2.3", ...args], {
    encoding: "utf8",
    env: { ...process.env, npm_config_offline: "true", npm_config_update_notifier: "false", npm_config_cache: join(root, ".npm") },
  });
}

test("a root-only bump raises only the root version, not workspace pins or the lockfile (#110)", (t) => {
  const root = fixture(t, { "package.json": manifest("0.0.0"), "packages/core/package.json": CORE, "package-lock.json": LOCK });
  const result = bump(root, "--root-only");
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(readFileSync(join(root, "package.json"), "utf8"), manifest("1.2.3", "0.0.0"));
  assert.equal(readFileSync(join(root, "packages/core/package.json"), "utf8"), CORE);
  assert.equal(readFileSync(join(root, "package-lock.json"), "utf8"), LOCK);
});

test("a failed npm check leaves the root manifest untouched (#110)", (t) => {
  const root = fixture(t, { "package.json": manifest("0.0.0"), "packages/core/package.json": CORE });
  const result = bump(root, "--root-only");
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.equal(readFileSync(join(root, "package.json"), "utf8"), manifest("0.0.0"));
  assert.match(result.stderr, /npm ci --dry-run failed/);
});

test("a full bump checks the planned versions and updates the manifests and lockfile (#110)", (t) => {
  const root = fixture(t, { "package.json": manifest("0.0.0"), "packages/core/package.json": CORE, "package-lock.json": LOCK });
  const result = bump(root);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(readFileSync(join(root, "package.json"), "utf8"), manifest("1.2.3"));
  assert.equal(readFileSync(join(root, "packages/core/package.json"), "utf8"), workspaceManifest("@pivot/core", "1.2.3"));
  assert.equal(readFileSync(join(root, "package-lock.json"), "utf8"), LOCK.replaceAll('"0.0.0"', '"1.2.3"'));
});
