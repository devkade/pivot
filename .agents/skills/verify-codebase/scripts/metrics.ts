#!/usr/bin/env node
// Measures the checkout it runs in and writes metrics.json and metrics.md: size by area, the module import graph and
// textual call sites of exported functions, and every verification branch with what it touches and, when asked, its
// measured cost. Read-only on the checkout: it writes only under --out.
//
//   node .agents/skills/verify-codebase/scripts/metrics.ts [--tests none|fast|full] [--out <dir>] [--baseline <dir>]
//
// --tests none   static only (seconds)
// --tests fast   also times typecheck, check:deps, check:stale-paths, check:tests and each unit area (default, ~30 s)
// --tests full   also times the e2e suite at PIVOT_KILL_REPEATS=1 with the compile cache (~1 min more)
// --baseline     a previous run's directory; metrics.md gets a delta column against its metrics.json
//
// Exit 0: report written and every branch it ran passed. 1: a branch it ran failed (the report still says which). 2: bad use.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, homedir, loadavg, tmpdir } from "node:os";
import { dirname, join, normalize, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { tests: { type: "string", default: "fast" }, out: { type: "string" }, baseline: { type: "string" } },
});
const mode = values.tests;
if (mode !== "none" && mode !== "fast" && mode !== "full") {
  console.error("--tests must be none, fast or full");
  process.exit(2);
}

const git = (...args: string[]): string => spawnSync("git", args, { encoding: "utf8" }).stdout.trim();
const root = git("rev-parse", "--show-toplevel");
if (root === "") {
  console.error("run inside the Pivot checkout");
  process.exit(2);
}
process.chdir(root);
// Children inherit PWD; a shell under a symlinked /tmp would hand them the other spelling of this path, and tsc then
// sees every file twice and fails on types that are the same.
process.env.PWD = root;
const sha = git("rev-parse", "--short", "HEAD");
const dirty = git("status", "--porcelain").split("\n").filter(Boolean);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = resolve(values.out ?? join(homedir(), ".local", "state", "pivot", "verify-codebase", `${stamp}-${sha}`));
mkdirSync(out, { recursive: true });

const files = git("ls-files").split("\n").filter(Boolean);
const read = (path: string): string => readFileSync(path, "utf8");
const codeLines = (text: string): number => text.split("\n").filter((line) => line.trim() !== "").length;

// ---- 1. Size by area -------------------------------------------------------------------------------------------
// An area is where a file sits and what it is for; a file belongs to the first pattern it matches.
// Per-package areas come from the workspace directories themselves (packages/*, extensions/*), not a hand-kept
// list, so a new package shows up here the day it exists, the same way issue 01 reads the workspaces for tests.
// e2e has no src/ of its own (test/, eval/, live/ instead) and keeps its own static entries below.
function packageAreas(baseDir: "packages" | "extensions"): (readonly [string, RegExp])[] {
  return readdirSync(baseDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .filter((pkg) => !(baseDir === "packages" && pkg === "e2e"))
    .flatMap((pkg) => {
      const dir = `${baseDir}/${pkg}`;
      const entries: (readonly [string, RegExp])[] = [];
      if (existsSync(`${dir}/src`)) entries.push([`${pkg} src`, new RegExp(`^${dir}/src/.*\\.ts$`)]);
      if (existsSync(`${dir}/prompts`)) entries.push([`${pkg} prompts (model-facing prose)`, new RegExp(`^${dir}/prompts/.*\\.md$`)]);
      if (existsSync(`${dir}/test`)) entries.push([`${pkg} test`, new RegExp(`^${dir}/test/.*\\.ts$`)]);
      return entries;
    });
}
const AREAS: readonly (readonly [string, RegExp])[] = [
  ...packageAreas("packages"),
  ...packageAreas("extensions"),
  ["e2e test", /^packages\/e2e\/test\/.*\.ts$/],
  ["e2e eval", /^packages\/e2e\/(eval|live)\/.*\.ts$/],
  ["repo scripts", /^scripts\/.*\.(ts|sh)$/],
  ["formal models (TLA+)", /^verification\/.*\.tla$/],
  ["project skills", /^\.agents\/skills\/.*\.(md|sh|ts)$/],
  ["docs", /^(docs\/.*|GLOSSARY|AGENTS|README)\.?.*\.md$/],
];
interface Area { readonly name: string; files: number; lines: number }
const areas: Area[] = AREAS.map(([name]) => ({ name, files: 0, lines: 0 }));
const srcFiles: { path: string; lines: number }[] = [];
for (const path of files) {
  const index = AREAS.findIndex(([, pattern]) => pattern.test(path));
  if (index < 0 || !existsSync(path)) continue;
  const lines = codeLines(read(path));
  areas[index]!.files += 1;
  areas[index]!.lines += lines;
  if (/^(packages|extensions)\/[^/]+\/src\/.*\.ts$/.test(path)) srcFiles.push({ path, lines });
}
const sum = (pick: (a: Area) => boolean): number => areas.filter(pick).reduce((n, a) => n + a.lines, 0);
const srcLines = sum((a) => a.name.endsWith(" src"));
const testLines = sum((a) => a.name.endsWith(" test"));

// ---- 2. Structure: module imports and textual call sites ------------------------------------------------------
// Static text, not the type checker: an import is `import|export ... from "x"` or `import("x")` with a literal; a call
// site is `name(` in another src file, not `x.name(` (a spread `...name(` counts). Good enough to rank; a dynamic or aliased call is missed.
const srcSet = new Set(srcFiles.map((f) => f.path));
const packageEntry = new Map<string, string>();
for (const dir of ["packages", "extensions"]) {
  for (const path of srcSet) {
    const match = new RegExp(`^${dir}/([^/]+)/src/index\\.ts$`).exec(path);
    if (!match) continue;
    const pkg = JSON.parse(read(`${dir}/${match[1]}/package.json`)) as { name: string };
    packageEntry.set(pkg.name, path);
  }
}
const packageOf = (path: string): string => path.split("/").slice(0, 2).join("/");
// Group 1 is "type" for `import type` / `export type`: such an edge vanishes at runtime, so a cycle made only of them is
// harmless. So does an import whose every named specifier is `type X`.
const IMPORT = /(?:import|export)\s+(type\s)?[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
const edges = new Map<string, Set<string>>();
const valueEdges = new Map<string, Set<string>>();
for (const path of srcSet) {
  const targets = new Set<string>();
  const values = new Set<string>();
  for (const match of read(path).matchAll(IMPORT)) {
    const spec = match[2] ?? match[3]!;
    let target: string | undefined;
    if (spec.startsWith(".")) target = normalize(join(dirname(path), spec));
    else if (packageEntry.has(spec)) target = packageEntry.get(spec);
    if (target === undefined || !srcSet.has(target) || target === path) continue;
    targets.add(target);
    // `import { type A, type B } from` erases at runtime like `import type`; one plain specifier keeps the edge.
    const named = /\{([^}]*)\}/.exec(match[0])?.[1];
    const inlineTypesOnly = named !== undefined && !/^\s*\w+\s*,/.test(match[0].replace(/^(?:import|export)\s+/, "")) && named.split(",").map((part) => part.trim()).filter(Boolean).every((part) => part.startsWith("type "));
    if (match[1] === undefined && !inlineTypesOnly) values.add(target);
  }
  edges.set(path, targets);
  valueEdges.set(path, values);
}
const fanIn = new Map<string, number>([...srcSet].map((p) => [p, 0]));
for (const targets of edges.values()) for (const t of targets) fanIn.set(t, (fanIn.get(t) ?? 0) + 1);
const crossPackage = new Map<string, number>();
for (const [from, targets] of edges) {
  for (const to of targets) {
    if (packageOf(from) === packageOf(to)) continue;
    const key = `${packageOf(from)} -> ${packageOf(to)}`;
    crossPackage.set(key, (crossPackage.get(key) ?? 0) + 1);
  }
}
// Import cycles (Tarjan): each strongly connected set of more than one module, over a given edge set.
function cyclesOf(graph: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const cycles: string[][] = [];
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const visit = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const component: string[] = [];
    let w: string;
    do {
      w = stack.pop()!;
      onStack.delete(w);
      component.push(w);
    } while (w !== v);
    if (component.length > 1) cycles.push(component.sort());
  };
  for (const v of srcSet) if (!index.has(v)) visit(v);
  return cycles;
}
const cycles = cyclesOf(valueEdges);
const typeOnlyCycles = cyclesOf(edges).filter((c) => !cycles.some((v) => c.every((m) => v.includes(m))));
// Exported functions and their call sites in other src files (tests excluded, so "0" means only tests or nothing call it).
const EXPORTED_FN = /^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/gm;
const srcText = new Map([...srcSet].map((p) => [p, read(p)]));
const testText = files.filter((p) => /^(packages|extensions)\/[^/]+\/(test|eval|live)\/.*\.ts$/.test(p) && existsSync(p)).map(read).join("\n");
const functions: { name: string; file: string; callers: number; sites: number; ownSites: number; inTests: boolean }[] = [];
for (const [file, text] of srcText) {
  for (const match of text.matchAll(EXPORTED_FN)) {
    const name = match[1] ?? match[2]!;
    const call = new RegExp(`(?<![\\w$])(?<!(?<!\\.)\\.)${name.replace(/\$/g, "\\$")}\\s*\\(`, "g");
    // A `function name(` declaration matches the call pattern itself; an arrow const does not.
    const ownSites = (text.match(call)?.length ?? 0) - (match[1] !== undefined ? 1 : 0);
    let callers = 0;
    let sites = 0;
    for (const [other, otherText] of srcText) {
      if (other === file) continue;
      const n = otherText.match(call)?.length ?? 0;
      if (n > 0) callers += 1;
      sites += n;
    }
    const inTests = new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`).test(testText);
    functions.push({ name, file, callers, sites, ownSites, inTests });
  }
}

// ---- 3. Verification branches ---------------------------------------------------------------------------------
// `touches` says what real thing the branch exercises, so a reader can tell a check of the designer's own model from
// one that meets the outside world. `run` is measured here; `how` is how a person runs the rest.
interface Branch {
  readonly id: string;
  readonly command: string;
  readonly touches: string;
  readonly inCi: string;
  readonly run?: { readonly mode: "fast" | "full"; readonly argv: readonly string[]; readonly env?: Record<string, string> };
  result?: { exit: number; seconds: number; tests?: number; pass?: number; fail?: number; skipped?: number };
  notRun?: string;
}
const unit = (glob: string): readonly string[] => ["node", "--test", glob];
// The unit areas are the ones `pnpm run test:unit` runs (scripts/test-unit.ts reads them from the workspaces), so a new
// package with a test directory gets a row without an edit here. What each area touches is known only for these.
const { unitAreas } = (await import(pathToFileURL(join(root, "scripts", "test-unit.ts")).href)) as {
  unitAreas: (root: string) => readonly { readonly dir: string; readonly files: readonly string[] }[];
};
const TOUCHES: Readonly<Record<string, string>> = {
  "packages/core": "in-process core on MemoryStorage, fake extensions, faux models",
  "packages/host": "host assembly, its HTTP server and the page's settings panel, real SQLite files, fake extensions",
  "packages/extension-api": "contracts against the SDK's own fakes",
  "extensions/messenger": "messenger against a fake Discord transport",
  "extensions/watchdog": "Watchdog against fake reads",
  "extensions/coding-tools": "the coding tools on a real temp directory, and the agent contract",
  "extensions/agent-skills": "the skills section over a temp skills directory, and the agent contract",
  "packages/console": "the page's state and parsing in Node, server-rendered React markup, and the Vite dev proxy; no browser",
  scripts: "the repo's own check scripts",
};
const areaName = (dir: string): string => (dir === "scripts" ? "scripts" : dir.split("/").pop()!);
const UNIT_CI = "PR: the areas its change reaches (scripts/affected.ts); push: all";
const checkDepsRules = /Rule = ([^;]+);/.exec(readFileSync(join(root, "scripts", "check-deps.ts"), "utf8"))?.[1]?.match(/"B[^"]+"/g) ?? [];
const branches: Branch[] = [
  { id: "typecheck", command: "pnpm run typecheck", touches: "types only", inCi: "every PR", run: { mode: "fast", argv: ["pnpm", "run", "-s", "typecheck"] } },
  {
    id: "check:deps",
    command: "pnpm run check:deps",
    touches: `source text (boundary rules ${checkDepsRules.length > 0 ? `${checkDepsRules[0]!.slice(1, -1)}-${checkDepsRules.at(-1)!.slice(1, -1)}` : "B*"})`,
    inCi: "every PR",
    run: { mode: "fast", argv: ["pnpm", "run", "-s", "check:deps"] },
  },
  { id: "check:stale-paths", command: "pnpm run check:stale-paths", touches: "source and doc text (S1-S4)", inCi: "every PR", run: { mode: "fast", argv: ["pnpm", "run", "-s", "check:stale-paths"] } },
  { id: "check:internal-config", command: "pnpm run check:internal-config", touches: "repository text (machine-specific configuration)", inCi: "check workflow", run: { mode: "fast", argv: ["pnpm", "run", "-s", "check:internal-config"] } },
  { id: "check:tests", command: "pnpm run check:tests", touches: "test source text (assertions that cannot fail, fakes nothing receives), against a baseline", inCi: "every PR", run: { mode: "fast", argv: ["pnpm", "run", "-s", "check:tests"] } },
  ...unitAreas(root).map(
    (area): Branch => ({
      id: `unit:${areaName(area.dir)}`,
      command: area.dir === "scripts" ? "node --test 'scripts/**/*.test.ts'" : `node --test '${area.dir}/test/**/*.test.ts'`,
      touches: TOUCHES[area.dir] ?? "the package's own tests",
      inCi: UNIT_CI,
      run: { mode: "fast", argv: ["node", "--test", ...area.files] },
    }),
  ),
  {
    id: "e2e",
    command: "pnpm run test:e2e",
    touches: "real child processes, real SIGKILL and SQLite, and real Chrome driving the page (console suite); fake Discord, scripted models",
    inCi: "PR: the suites its change reaches (scripts/e2e-affected.ts), the console browser suite only with --with-console; push: all; 1 repeat, merge kill set, 4 shards",
    run: { mode: "full", argv: unit("packages/e2e/test/**/*.test.ts"), env: { NODE_COMPILE_CACHE: join(tmpdir(), "pivot-node-compile-cache") } },
  },
  { id: "tla:ticket-periods", command: "verification/ticket-periods/run.sh (skill verify-ticket-periods)", touches: "TLC over a hand-written model of the code", inCi: "no", notRun: "needs a Java runtime and TLC; run by hand" },
  { id: "evals", command: "node packages/e2e/eval/<name>/run.ts", touches: "real model calls on designer-written scenes; routing also adapts CLINC150 and MultiWOZ", inCi: "no", notRun: "spends model budget; run by hand" },
  { id: "verify-pivot", command: "skill verify-pivot", touches: "real Discord, real models, real host", inCi: "no", notRun: "posts to Discord; a person runs it" },
  { id: "verify-environments", command: "skill verify-environments", touches: "sandbox host, local release assets and simulated launchd", inCi: "artifact tests only", notRun: "drive host isolation by hand after path changes" },
];
const parseNodeTest = (text: string, key: string): number | undefined => {
  const match = new RegExp(`^ℹ ${key} (\\d+)$`, "m").exec(text);
  return match ? Number(match[1]) : undefined;
};
const wanted = (b: Branch): boolean => b.run !== undefined && (mode === "full" || (mode === "fast" && b.run.mode === "fast"));
const loadBefore = loadavg()[0]!;
for (const branch of branches) {
  if (!wanted(branch)) {
    branch.notRun ??= mode === "none" ? "--tests none" : "--tests full only";
    continue;
  }
  const [cmd, ...args] = branch.run!.argv;
  const started = process.hrtime.bigint();
  const run = spawnSync(cmd!, args, { encoding: "utf8", env: { ...process.env, ...branch.run!.env }, maxBuffer: 256 * 1024 * 1024 });
  const seconds = Number(process.hrtime.bigint() - started) / 1e9;
  const text = `${run.stdout}\n${run.stderr}`;
  writeFileSync(join(out, `${branch.id.replace(/:/g, "-")}.log`), text);
  branch.result = {
    exit: run.status ?? 1,
    seconds: Math.round(seconds * 10) / 10,
    tests: parseNodeTest(text, "tests"),
    pass: parseNodeTest(text, "pass"),
    fail: parseNodeTest(text, "fail"),
    skipped: parseNodeTest(text, "skipped"),
  };
  console.error(`${branch.id}: exit ${branch.result.exit} in ${branch.result.seconds} s`);
}
const loadAfter = loadavg()[0]!;
// Test cases per area, counted from source so the static report has them even with --tests none.
const caseCount = (prefix: RegExp): number =>
  files.filter((p) => prefix.test(p) && p.endsWith(".ts") && existsSync(p)).reduce((n, p) => n + (read(p).match(/^\s*(?:test|it)\(/gm)?.length ?? 0), 0);
const declaredCases: Record<string, number> = Object.fromEntries([
  ...unitAreas(root).map((area) => [areaName(area.dir), caseCount(area.dir === "scripts" ? /^scripts\// : new RegExp(`^${area.dir}/test/`))]),
  ["e2e", caseCount(/^packages\/e2e\/test\//)],
]);

// ---- Write ------------------------------------------------------------------------------------------------------
const isTesting = (file: string): boolean => /\/testing(\/|\.ts$)/.test(file);
const lonely = (pick: (f: (typeof functions)[number]) => boolean): string[] =>
  functions.filter((f) => f.callers === 0 && !f.file.endsWith("/index.ts") && pick(f)).map((f) => `${f.file}:${f.name}`).sort();
const topBy = <T>(items: readonly T[], key: (t: T) => number, n: number): T[] => [...items].sort((a, b) => key(b) - key(a)).slice(0, n);
const metrics = {
  checkout: { root, sha, dirtyFiles: dirty.length, measuredAt: new Date().toISOString(), node: process.version, cores: cpus().length, load1: { before: loadBefore, after: loadAfter } },
  size: { srcLines, testLines, testToSrc: Math.round((testLines / srcLines) * 100) / 100, areas, largestSrc: topBy(srcFiles, (f) => f.lines, 10) },
  structure: {
    modules: srcSet.size,
    importEdges: [...edges.values()].reduce((n, t) => n + t.size, 0),
    crossPackage: Object.fromEntries([...crossPackage].sort()),
    cycles,
    typeOnlyCycles,
    mostImported: topBy([...fanIn].map(([file, n]) => ({ file, importers: n })), (m) => m.importers, 10),
    mostImporting: topBy([...edges].map(([file, t]) => ({ file, imports: t.size })), (m) => m.imports, 10),
    exportedFunctions: functions.length,
    // Exports no other src file calls, split by why: test helpers (src/testing*) are for tests by design; an export a
    // test names is the test's seam; one used only in its own file could drop `export`; one used nowhere in src or tests
    // is reached only through an index re-export by a caller outside this repo, or is dead.
    noSrcCaller: {
      testHelpers: lonely((f) => isTesting(f.file)),
      forTests: lonely((f) => !isTesting(f.file) && f.inTests),
      fileLocal: lonely((f) => !isTesting(f.file) && !f.inTests && f.ownSites > 0),
      nowhere: lonely((f) => !isTesting(f.file) && !f.inTests && f.ownSites === 0),
    },
    mostCalled: topBy(functions, (f) => f.sites, 10),
  },
  verification: { mode, declaredCases, branches },
};
writeFileSync(join(out, "metrics.json"), `${JSON.stringify(metrics, null, 2)}\n`);

const base = values.baseline ? (JSON.parse(read(join(values.baseline, "metrics.json"))) as typeof metrics) : undefined;
const delta = (now: number, then: number | undefined): string => (then === undefined ? "" : ` (${now - then >= 0 ? "+" : ""}${Math.round((now - then) * 10) / 10})`);
const md: string[] = [];
md.push(`# Codebase metrics ${sha}${dirty.length ? ` + ${dirty.length} uncommitted files` : ""}`, "");
md.push(`Measured ${metrics.checkout.measuredAt} on node ${process.version}, ${cpus().length} cores, load ${loadBefore.toFixed(1)} -> ${loadAfter.toFixed(1)}.${base ? ` Deltas against ${base.checkout.sha}.` : ""}`);
// Judged on the load before the run: the e2e suite itself drives the load past the core count, so the load after says
// nothing about other jobs.
if (loadBefore > cpus().length) md.push("", `**Timings are not comparable:** the 1-minute load before the run (${loadBefore.toFixed(1)}) exceeded the core count; another job shared the machine.`);
md.push("", "## Size", "", `src ${srcLines}${delta(srcLines, base?.size.srcLines)} non-blank lines, tests ${testLines}${delta(testLines, base?.size.testLines)}, test/src ${metrics.size.testToSrc}.`, "");
md.push("| Area | Files | Lines |", "|---|---|---|");
for (const a of areas) md.push(`| ${a.name} | ${a.files} | ${a.lines}${delta(a.lines, base?.size.areas.find((b) => b.name === a.name)?.lines)} |`);
md.push("", "Largest src files:", "", ...metrics.size.largestSrc.map((f) => `- ${f.path}: ${f.lines}`));
md.push("", "## Structure", "", `${srcSet.size} src modules, ${metrics.structure.importEdges} import edges, ${functions.length} exported functions. Runtime import cycles: ${cycles.length === 0 ? "none" : cycles.length}; type-only cycles (harmless at runtime): ${typeOnlyCycles.length}.`, "");
for (const cycle of cycles) md.push(`- runtime cycle: ${cycle.join(" <-> ")}`);
for (const cycle of typeOnlyCycles) md.push(`- type-only cycle: ${cycle.join(" <-> ")}`);
md.push("");
md.push("Cross-package imports (module edges):", "", ...Object.entries(metrics.structure.crossPackage).map(([k, n]) => `- ${k}: ${n}`));
md.push("", "Most imported modules (fan-in):", "", ...metrics.structure.mostImported.map((m) => `- ${m.file}: ${m.importers}`));
md.push("", "Modules importing the most (fan-out):", "", ...metrics.structure.mostImporting.map((m) => `- ${m.file}: ${m.imports}`));
md.push("", "Most called exported functions (call sites in other src files):", "", ...metrics.structure.mostCalled.map((f) => `- ${f.name} (${f.file}): ${f.sites} sites in ${f.callers} files`));
const lone = metrics.structure.noSrcCaller;
md.push("", `Exported functions no other src file calls: ${lone.testHelpers.length} test helpers and ${lone.forTests.length} test seams (expected), ${lone.fileLocal.length} used only in their own file (could drop \`export\`), ${lone.nowhere.length} used nowhere in src or tests (an index re-export for outside callers, or dead):`, "");
md.push(...lone.fileLocal.map((f) => `- own file only: ${f}`), ...lone.nowhere.map((f) => `- nowhere: ${f}`));
md.push("", "## Verification branches", "", `Test cases declared in source: ${Object.entries(declaredCases).map(([k, n]) => `${k} ${n}`).join(", ")}.`, "");
md.push("| Branch | Touches | CI | Result |", "|---|---|---|---|");
for (const b of branches) {
  const r = b.result;
  const then = base?.verification.branches.find((x) => x.id === b.id)?.result?.seconds;
  const cell = r
    ? `${r.exit === 0 ? "pass" : `**FAIL (exit ${r.exit})**`} ${r.seconds} s${delta(r.seconds, then)}${r.tests !== undefined ? `, ${r.pass}/${r.tests} pass${r.skipped ? `, ${r.skipped} skipped` : ""}` : ""}`
    : `not run: ${b.notRun}`;
  md.push(`| \`${b.id}\` | ${b.touches} | ${b.inCi} | ${cell} |`);
}
writeFileSync(join(out, "metrics.md"), `${md.join("\n")}\n`);
console.log(out);
process.exitCode = branches.some((b) => b.result && b.result.exit !== 0) ? 1 : 0;
