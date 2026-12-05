#!/usr/bin/env node
// The unit layer, found rather than listed. Every workspace package that has a `test/`
// directory contributes its `test/**/*.test.ts`; the e2e package is left to the selector, which runs its suites on
// their own. One `node --test` over all of them keeps the parallel run the hand list had, and a package added later
// needs no edit here (a test asserts that).
//
//   node scripts/test-unit.ts [--list] [-- <node --test flags, e.g. --test-shard=1/2>]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutRepository } from "./git-env.ts";
import { splitTestArgs, testRunnerArgs } from "./split-test-args.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["packages/e2e"]);

export interface UnitArea {
  readonly dir: string;
  readonly files: readonly string[];
}

function testFiles(dir: string, root: string): readonly string[] {
  const out: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".test.ts")) out.push(path);
    }
  };
  if (existsSync(join(root, dir, "test"))) walk(`${dir}/test`);
  return out.sort();
}

export function unitAreas(root = ROOT): readonly UnitArea[] {
  const rootPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { workspaces: readonly string[] };
  const dirs = rootPackage.workspaces.flatMap((pattern) => {
    const base = pattern.replace(/\/\*$/, "");
    if (!pattern.endsWith("/*")) return existsSync(join(root, pattern)) ? [pattern] : [];
    return readdirSync(join(root, base), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${base}/${entry.name}`);
  });
  const areas: UnitArea[] = [];
  // The repository's own scripts are a unit area too: they are not a workspace, but their tests are cheap and global.
  const scriptFiles = existsSync(join(root, "scripts"))
    ? readdirSync(join(root, "scripts"))
        .filter((name) => name.endsWith(".test.ts"))
        .map((name) => `scripts/${name}`)
        .sort()
    : [];
  if (scriptFiles.length > 0) areas.push({ dir: "scripts", files: scriptFiles });
  for (const dir of dirs.sort()) {
    if (SKIP.has(dir)) continue;
    const files = testFiles(dir, root);
    if (files.length > 0) areas.push({ dir, files });
  }
  return areas;
}

/**
 * `node --test` over `files` for a hook: without the variables git exports to name the repository being committed
 * (`git-env.ts`, `hook-fixture.ts` pins it).
 */
export function runUnitTests(files: readonly string[], passthrough: readonly string[] = [], env: NodeJS.ProcessEnv = process.env): number {
  // The runner's own defaults come from this process's environment, not `env`, which is what the hook strips.
  return spawnSync(process.execPath, ["--test", ...testRunnerArgs(passthrough), ...files], { stdio: "inherit", cwd: ROOT, env: withoutRepository(env) }).status ?? 1;
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { args: own, passthrough } = splitTestArgs(process.argv.slice(2));
  const areas = unitAreas();
  if (own.includes("--list")) {
    for (const area of areas) console.log(`${area.dir}: ${area.files.length} file(s)`);
    process.exit(0);
  }
  const files = areas.flatMap((area) => area.files);
  const status = runUnitTests(files, passthrough);
  process.exit(status);
}
