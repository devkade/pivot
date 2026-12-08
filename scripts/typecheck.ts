#!/usr/bin/env node
// Both TypeScript projects, with the compiler's build info kept between runs. `tsc` re-checks the whole program every
// time, about 17 s for the tree and 9 s for the page on an idle 10-core host, on every check (`check:static` runs on
// each commit and each push). With `--incremental` a run with nothing changed finishes in about 7 s and 5 s, and a run
// after an edit in 13 s and 5 s, because the compiler reads its own last result instead of re-checking it.
//
//   node scripts/typecheck.ts           both projects
//   node scripts/typecheck.ts --fresh   ignore the build info (what `tsc -p ...` did before)
//
// The build info lives under `node_modules/.cache/pivot-tsc/`, so it is never committed and an install does not see it.
// A tree with no build info costs exactly what it cost before; the first run writes them.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const CACHE = join(ROOT, "node_modules", ".cache", "pivot-tsc");
export const PROJECTS = ["tsconfig.json", "packages/console/tsconfig.json"] as const;

/** Each project's `tsc` arguments: the project, its own build info, and no output (`noEmit` is the projects' own). */
export function argsFor(project: string, fresh: boolean, cache = CACHE): readonly string[] {
  const name = project.replace(/[^a-z0-9]+/gi, "-");
  return ["-p", project, ...(fresh ? [] : ["--incremental", "--tsBuildInfoFile", join(cache, `${name}.tsbuildinfo`)])];
}

function main(argv: readonly string[]): number {
  const fresh = argv.includes("--fresh");
  if (fresh) rmSync(CACHE, { recursive: true, force: true });
  mkdirSync(CACHE, { recursive: true });
  for (const project of PROJECTS) {
    const result = spawnSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), ...argsFor(project, fresh)], { cwd: ROOT, stdio: "inherit" });
    if ((result.status ?? 1) !== 0) return result.status ?? 1;
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
