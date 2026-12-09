import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pnpmStoreDirOf } from "../src/pnpm-store.ts";

const tree = (): string => mkdtempSync(join(tmpdir(), "pivot-pnpm-store-"));

function manifest(root: string, body: string): string {
  mkdirSync(join(root, "node_modules"), { recursive: true });
  writeFileSync(join(root, "node_modules", ".modules.yaml"), body);
  return root;
}

// The form pnpm 11.8.0 writes: JSON under a `.yaml` name, the store named at the top level among a hundred other keys.
test("the store the tree was installed from is the one a shell is told", () => {
  const root = manifest(tree(), JSON.stringify({ hoistedDependencies: {}, storeDir: "/m/pnpm/store/v11", virtualStoreDir: ".pnpm" }, null, 2));
  assert.equal(pnpmStoreDirOf(root), "/m/pnpm/store/v11");
});

// The form a real install leaves on this machine, read from the tree this test runs in: pnpm is the package manager, so
// its own manifest is here. Skipped where node_modules is absent rather than pinned to a path (no machine detail in the
// repository).
test("the manifest this checkout's own pnpm wrote names its store", (t) => {
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  if (!existsSync(join(repo, "node_modules", ".modules.yaml"))) return t.skip("this tree has no pnpm install");
  const dir = pnpmStoreDirOf(repo);
  assert.ok(dir !== undefined, "a manifest pnpm wrote is read");
  assert.ok(dir.startsWith("/"), `${dir} is absolute`);
});

// A YAML document, should pnpm write one: the same key on its own line.
test("a manifest written as YAML is read too, so a form change cannot silently unfix this", () => {
  const root = manifest(tree(), "hoistedDependencies: {}\nstoreDir: /m/pnpm/store/v11\nvirtualStoreDir: .pnpm\n");
  assert.equal(pnpmStoreDirOf(root), "/m/pnpm/store/v11");
});

test("a tree with no manifest names no store, so pnpm keeps its own default", () => {
  assert.equal(pnpmStoreDirOf(tree()), undefined);
});

test("a manifest this cannot read names no store rather than a guess", () => {
  assert.equal(pnpmStoreDirOf(manifest(tree(), "not a manifest at all")), undefined);
});

test("a storeDir that is not an absolute path names no store: it would resolve against the worktree", () => {
  assert.equal(pnpmStoreDirOf(manifest(tree(), JSON.stringify({ storeDir: "store/v11" }))), undefined);
});
