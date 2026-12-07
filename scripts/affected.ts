#!/usr/bin/env node
// Which unit tests a change reaches. The e2e side already exists in `e2e-affected.ts`; this
// reads the workspace graph and answers the same question one layer up, so a change runs the unit and contract tests of
// the packages it can break instead of all 1000 of them.
//
//   node scripts/affected.ts --list [--base <ref>]     what would run, per path, and why
//   node scripts/affected.ts [--base <ref>]            run it (node --test over the selection)
//   node scripts/affected.ts --dev [--base <ref>] [--with-console]
//                                                      unit selection, then the e2e selection (the console browser
//                                                      suite only with --with-console; see e2e-affected.ts)
//
// A path it cannot place selects everything and says so: over-selecting costs time, under-selecting loses a failure.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { selectFiles, type FileSelection } from "./import-graph.ts";
import { splitTestArgs } from "./split-test-args.ts";
import { runUnitTests, unitAreas } from "./test-unit.ts";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const ALL = "all" as const;

export interface Workspace {
  readonly dir: string;
  readonly name: string;
  readonly deps: readonly string[];
}

export function workspaces(root = ROOT): readonly Workspace[] {
  const rootPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { workspaces: readonly string[] };
  const dirs = rootPackage.workspaces.flatMap((pattern) => {
    const base = pattern.replace(/\/\*$/, "");
    if (!pattern.endsWith("/*")) return existsSync(join(root, pattern)) ? [pattern] : [];
    return readdirSync(join(root, base), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${base}/${entry.name}`);
  });
  return dirs.sort().map((dir) => {
    const file = join(root, dir, "package.json");
    const pkg = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { name?: string; dependencies?: Record<string, string> }) : {};
    const deps = Object.keys(pkg.dependencies ?? {}).filter((dep) => dep.startsWith("@pivot/"));
    return { dir, name: pkg.name ?? dir, deps };
  });
}

// The repository's own scripts are their own unit area; they are not a workspace, but their tests run with the rest.
const SCRIPTS = "scripts";

// The workspace a path belongs to, longest prefix first (packages/core/src/x.ts -> packages/core).
export function packageOf(path: string, all: readonly Workspace[]): string | undefined {
  if (path === SCRIPTS || path.startsWith(`${SCRIPTS}/`)) return SCRIPTS;
  return all
    .filter((workspace) => path === workspace.dir || path.startsWith(`${workspace.dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0]?.dir;
}

// The packages to run: the ones a changed path belongs to, plus every package that depends on them, transitively.
export function reach(paths: readonly string[], all = workspaces()): ReadonlySet<string> | typeof ALL {
  const byName = new Map(all.map((workspace) => [workspace.name, workspace]));
  const seeds = new Set<string>();
  for (const path of paths) {
    const dir = packageOf(path, all);
    if (dir === undefined) return ALL;
    seeds.add(dir);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const workspace of all) {
      if (seeds.has(workspace.dir)) continue;
      if (workspace.deps.some((dep) => {
        const dependency = byName.get(dep);
        return dependency !== undefined && seeds.has(dependency.dir);
      })) {
        seeds.add(workspace.dir);
        grew = true;
      }
    }
  }
  return seeds;
}

// One line per changed path: the packages it reaches, or why it reaches all of them.
export function explain(paths: readonly string[], all = workspaces()): readonly { path: string; packages: ReadonlySet<string> | typeof ALL }[] {
  return paths.map((path) => {
    // The overview's core API list is pinned by a core test (packages/core/test/api-overview.test.ts).
    if (path === "docs/architecture/overview.md") return { path, packages: new Set(["packages/core"]) };
    // A package's prompt files are read at runtime and pinned by that package's tests (core's prompt-files.test.ts),
    // so they must not fall into the `.md` rule below.
    if (/^packages\/[^/]+\/prompts\//.test(path)) return { path, packages: reach([path], all) };
    // Other docs, records and skills change nothing a test can notice. Nor do the TLA+ models under verification/ (their
    // own run.sh checks them; e2e-affected.json already says the same) or the lint config, which check:static reads on
    // every run. Read as paths no package owns, they selected every unit test (9 of the last 200 commits on dev).
    if (/^(docs\/|\.scratch\/|\.agents\/|\.github\/|\.githooks\/|verification\/|.*\.md$)/.test(path) || path === "AGENTS.md" || path === "biome.jsonc") {
      return { path, packages: new Set<string>() };
    }
    return { path, packages: reach([path], all) };
  });
}

// The files `verify-ticket-periods` names: a change to one of them can break the Ticket period, so the crash tests run.
// Kept here rather than read from the skill's prose; a test asserts each exists.
export const PERIOD_FILES: readonly string[] = [
  "packages/core/src/ticket-task.ts",
  "packages/core/src/report.ts",
  "packages/core/src/deliver.ts",
  "packages/core/src/stop.ts",
  "packages/core/src/recovery.ts",
  "packages/core/src/assignment.ts",
  "packages/core/src/ticket-lookup.ts",
  "packages/core/src/runtime.ts",
];

// The crash and Recovery tests live in their own directory. They take most of core's time, so
// they run only when the period can have changed: one of PERIOD_FILES, the extension API they build on, the kits they
// share, or the directory itself.
export const RECOVERY_AREA = "packages/core/test/recovery/";
const RECOVERY_KITS = ["packages/core/test/recovery-kit.ts", "packages/core/test/stop-kit.ts", "packages/core/test/stop-main-kit.ts"];

export function recoveryReached(path: string): boolean {
  if (PERIOD_FILES.includes(path) || RECOVERY_KITS.includes(path)) return true;
  return path.startsWith("packages/extension-api/") || path.startsWith(RECOVERY_AREA);
}

// The release launcher's test builds and installs real release archives and takes 30 to 47 s on CI, so it runs only
// when a file it runs or copies into its fixture can have changed. Those include host files outside `scripts/`, which
// reach it here even though the scripts area does not depend on the host package.
export const LAUNCHER_TEST = "scripts/pivot.test.ts";
export const LAUNCHER_FILES: readonly string[] = [
  LAUNCHER_TEST,
  "scripts/pivot.mjs",
  "scripts/build-release.mjs",
  "scripts/deploy.sh",
  "packages/host/src/launchd-cli.ts",
  "packages/host/src/launchd.ts",
  "packages/host/src/paths.ts",
  "packages/host/launchd/",
];

export function launcherReached(path: string): boolean {
  return LAUNCHER_FILES.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));
}

// The unit files to run for a set of changed paths: the reached packages' tests, minus the crash and Recovery layer
// unless the period can have changed, and minus the launcher test unless a launcher file changed.
export function unitFilesFor(paths: readonly string[], all = workspaces(), areas = unitAreas()): readonly string[] {
  const selected = paths.length === 0 ? ALL : union(explain(paths, all));
  const crash = paths.some((path) => recoveryReached(path));
  const launcher = paths.some((path) => launcherReached(path));
  const files = selected === ALL ? areas.flatMap((area) => area.files) : areas.filter((area) => selected.has(area.dir)).flatMap((area) => area.files);
  const kept = files.filter((file) => (crash || !file.startsWith(RECOVERY_AREA)) && file !== LAUNCHER_TEST);
  return launcher ? [...kept, LAUNCHER_TEST] : kept;
}

/**
 * The file-level selection: the rule `import-graph.ts` falls back to is this file's own.
 *
 * No changed path means the base is the head (a push on the same commit, a detached checkout, a clean-tree rerun), which
 * the package rule reads as `ALL`. The graph adds files only inside its per-path loop, so an empty list would select
 * nothing and skip the unit run entirely; it is answered here instead of by an empty graph.
 */
export function graphSelection(paths: readonly string[], all = workspaces(), areas = unitAreas()): FileSelection {
  if (paths.length === 0) {
    const files = unitFilesFor([], all, areas);
    return { files, why: ["no changed path: every unit test (a path no test can be narrowed from)"], all: [""] };
  }
  const graph = selectFiles(
    paths,
    {
      classify: (path) => explain([path], all)[0]!.packages,
      fallback: (path) => unitFilesFor([path], all, areas),
      period: recoveryReached,
      areas,
      workspaces: all,
      recoveryArea: RECOVERY_AREA,
    },
    ROOT,
  );
  // A test that copies a file into a fixture instead of importing it is no graph edge, so the imports cannot reach it:
  // `pivot.test.ts` copies `launchd.ts` this way. The package rule adds that test by path, and the graph must keep the
  // same policy or a change to a launcher file would run its imports and skip the test that reads it (a review on this
  // branch's second head).
  if (paths.some((path) => launcherReached(path)) && !graph.files.includes(LAUNCHER_TEST)) {
    return { ...graph, files: [...graph.files, LAUNCHER_TEST], why: [...graph.why, `${LAUNCHER_TEST}: the launcher test copies a changed file, so the imports cannot reach it`] };
  }
  return graph;
}

// The packages every entry reaches, or ALL when any entry reaches everything.
function union(entries: readonly { readonly packages: ReadonlySet<string> | typeof ALL }[]): ReadonlySet<string> | typeof ALL {
  const selected = new Set<string>();
  for (const entry of entries) {
    if (entry.packages === ALL) return ALL;
    for (const dir of entry.packages) selected.add(dir);
  }
  return selected;
}

// The unit run and the e2e selection are started for a commit or push hook, so both drop the variables git exports to
// name the repository being committed (git-env.ts). runUnitTests is test-unit.ts's, so every test door sanitizes at the
// boundary where it starts the tests, and a runner invoked directly is covered too.
export { runUnitTests };

export function changedPaths(root: string, base: string | undefined): readonly string[] {
  const args = base === undefined ? ["diff", "--name-only", "HEAD"] : ["diff", "--name-only", `${base}...HEAD`];
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  // A base the checkout does not have (a depth-1 clone) must fail here: read as "nothing changed", it selected every
  // package on every pull request.
  if (result.status !== 0) throw new Error(`affected: git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  const tracked = result.stdout.split("\n").filter((line) => line.trim() !== "");
  // Untracked files are part of the change too (a new package's tests, a new script).
  const untracked = spawnSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).stdout.split("\n").filter((line) => line.trim() !== "");
  return [...new Set([...tracked, ...untracked])].sort();
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { args, passthrough } = splitTestArgs(process.argv.slice(2));
  const baseAt = args.indexOf("--base");
  const base = baseAt >= 0 ? args[baseAt + 1] : undefined;
  const paths = changedPaths(ROOT, base);
  const all = workspaces();
  const areas = unitAreas();
  const perPath = explain(paths, all);
  // No changed path means the base is the head (a push on the same commit, a detached checkout): run everything rather
  // than nothing, and say which happened.
  if (paths.length === 0) console.error("affected: no changed path against the base; selecting every package");
  // File level by default: a change runs the tests that reach the files it touched, not its package's whole area
  // (import-graph.ts). `--packages` selects the package rule instead, which is what a path the graph cannot place falls
  // back to anyway.
  const graph = args.includes("--packages") ? undefined : graphSelection(paths, all, areas);
  const files = graph === undefined ? unitFilesFor(paths, all, areas) : graph.files;

  if (args.includes("--list")) {
    const lines = graph === undefined ? perPath.map((e) => `${e.path}: ${e.packages === ALL ? "all packages (a path no package owns)" : e.packages.size === 0 ? "none (no test can see it)" : [...e.packages].sort().join(" ")}`) : graph.why;
    for (const line of lines) console.log(line);
    console.log(`\n${files.length} unit file(s)`);
    if (!paths.some((path) => recoveryReached(path))) console.log(`crash and Recovery tests skipped: no change to ${PERIOD_FILES.length} period files, the extension API or their kits`);
    if (!files.includes(LAUNCHER_TEST)) console.log(`launcher test skipped: no change to ${LAUNCHER_TEST} or a file it runs or copies`);
    process.exit(0);
  }
  if (files.length > 0) {
    const status = runUnitTests(files, passthrough);
    if (status !== 0) process.exit(status);
  }
  // --dev runs the e2e selection after the unit one, against the same base. It keeps the hook's environment here: it
  // reads the working tree with the index git handed the hook, and strips the variables itself before it runs a test.
  if (args.includes("--dev")) {
    const forward = [...(base === undefined ? [] : ["--base", base]), ...(args.includes("--with-console") ? ["--with-console"] : [])];
    const e2e = spawnSync(process.execPath, [join(ROOT, "scripts", "e2e-affected.ts"), ...forward], { stdio: "inherit", cwd: ROOT });
    process.exit(e2e.status ?? 1);
  }
}
