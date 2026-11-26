import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DIGEST_SKIPPED, workDigest } from "../src/digest.ts";

test("in a git work tree, an untracked tool byproduct git would list is left out too, and an untracked output is not", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-digest-git-"));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: root };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_NAMESPACE"]) delete env[name];
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env, stdio: "ignore" });
  git("init", "-q");
  await writeFile(join(root, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "base");
  const before = await workDigest(root);
  await mkdir(join(root, ".config", "probe"), { recursive: true });
  await writeFile(join(root, ".config", "probe", "settings"), "state\n");
  await mkdir(join(root, "src", "__pycache__"), { recursive: true });
  await writeFile(join(root, "src", "__pycache__", "m.pyc"), "x");
  assert.equal(await workDigest(root), before);
  await writeFile(join(root, "out.txt"), "an untracked output\n");
  assert.notEqual(await workDigest(root), before);
});

test("in a git work tree, a tracked file under a skipped name still counts: editing it changes the digest", async () => {
  const root = await mkdtemp(join(tmpdir(), "pivot-digest-tracked-"));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: root };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_NAMESPACE"]) delete env[name];
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env, stdio: "ignore" });
  git("init", "-q");
  await mkdir(join(root, ".config"));
  await writeFile(join(root, ".config", "dotnet-tools.json"), "{}\n");
  git("add", ".config/dotnet-tools.json");
  git("commit", "-q", "-m", "base");
  const before = await workDigest(root);
  await writeFile(join(root, ".config", "dotnet-tools.json"), '{"tools":{}}\n');
  assert.notEqual(await workDigest(root), before);
});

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
