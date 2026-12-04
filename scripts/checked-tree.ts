#!/usr/bin/env node
// Lets the pre-commit hook skip a `check:changed` that already passed on exactly what is being committed. Sessions ran
// `check:changed`, then committed, and the hook ran the same selection on the same tree a second time.
//
//   node scripts/checked-tree.ts "<shell command>"   run it; on a pass, record HEAD and the working tree it saw
//   node scripts/checked-tree.ts --fresh            exit 0 when HEAD and the staged tree are the recorded ones
//
// The record is HEAD plus the tree of the working tree, untracked files included, so it equals the staged tree only
// when the commit holds everything the run checked and nothing else. `check:changed` selects tests from the diff
// against HEAD, so the same HEAD and tree mean the same run. Nothing is recorded for a run with `--base` (another
// selection), a failing run, or a run during which the working tree changed. The record lives in the worktree's git
// dir, so each worktree has its own.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function git(args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  const result = spawnSync("git", args, { encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`checked-tree: git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function gitPath(name: string): string {
  return git(["rev-parse", "--path-format=absolute", "--git-path", name]);
}

function head(): string {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "none";
}

// The working tree as a tree object, built in a copy of the index so the real one is untouched.
function workingTreeKey(): string {
  const dir = mkdtempSync(join(tmpdir(), "pivot-checked-tree-"));
  try {
    const index = join(dir, "index");
    const real = gitPath("index");
    if (existsSync(real)) {
      copyFileSync(real, index);
      // Git re-reads an entry as new as the index file (racily clean) instead of trusting its stat. A copy dated now
      // would make a same-second, same-size edit look clean and the record would name content the run never saw.
      const { atime, mtime } = statSync(real);
      utimesSync(index, atime, mtime);
    }
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git(["add", "--all"], env);
    return `${head()} ${git(["write-tree"], env)}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main(): number {
  const args = process.argv.slice(2);
  if (args[0] === "--fresh") {
    const file = gitPath("pivot-checked-tree");
    const fresh = existsSync(file) && readFileSync(file, "utf8").trim() === `${head()} ${git(["write-tree"])}`;
    if (fresh) console.error("checked-tree: the last passing check:changed checked exactly this commit; not running it again");
    return fresh ? 0 : 1;
  }
  const command = args.join(" ");
  if (command.trim() === "") {
    console.error('usage: node scripts/checked-tree.ts "<shell command>" | --fresh');
    return 2;
  }
  if (/(^|\s)--base(\s|=|$)/.test(command)) return spawnSync(command, { shell: true, stdio: "inherit" }).status ?? 1;
  const before = workingTreeKey();
  const code = spawnSync(command, { shell: true, stdio: "inherit" }).status ?? 1;
  if (code === 0 && workingTreeKey() === before) writeFileSync(gitPath("pivot-checked-tree"), `${before}\n`);
  return code;
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
