import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DIGEST_SKIPPED, workDigest } from "../src/digest.ts";

test("the digest leaves out exactly this list of names: version control, dependencies, tool caches, settings and history", () => {
  assert.deepEqual([...DIGEST_SKIPPED].sort(), [
    ".bash_history",
    ".cache",
    ".config",
    ".git",
    ".ipynb_checkpoints",
    ".ipython",
    ".jupyter",
    ".lesshst",
    ".local",
    ".mypy_cache",
    ".node_repl_history",
    ".npm",
    ".pnpm-store",
    ".pytest_cache",
    ".python_history",
    ".ruff_cache",
    ".viminfo",
    ".wget-hsts",
    ".yarn",
    "__pycache__",
    "node_modules",
  ]);
});

test("a skipped name is skipped at any depth, and an output whose name only looks like one still counts", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-digest-"));
  await writeFile(join(root, "result.csv"), "a,b\n");
  await mkdir(join(root, "pkg"));
  const before = await workDigest(root);
  await mkdir(join(root, "pkg", "__pycache__"));
  await writeFile(join(root, "pkg", "__pycache__", "m.cpython-311.pyc"), "x");
  await mkdir(join(root, ".config", "matplotlib"), { recursive: true });
  await writeFile(join(root, ".config", "matplotlib", "matplotlibrc"), "x");
  await writeFile(join(root, ".python_history"), "print(1)\n");
  assert.equal(await workDigest(root), before);
  await writeFile(join(root, "config"), "an output named config");
  assert.notEqual(await workDigest(root), before);
});
