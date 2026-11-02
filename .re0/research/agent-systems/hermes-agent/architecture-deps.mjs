#!/usr/bin/env node
// Static dependency-graph scanner for NousResearch/hermes-agent.
// Dependency-free Node ESM. Reads files as text only; never imports or
// executes repository code.
//
// Units: JS/TS npm workspaces (from root package.json "workspaces") plus
// Python top-level packages (directories with __init__.py or substantial .py
// trees at the repo root) and a "root" unit for loose top-level .py modules.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname, sep } from "node:path";

const REPO = "NousResearch/hermes-agent";
const SHA = "63d0b94120027d487c9a5235b9ec64b696af1b26";

const repoDir = process.argv[2];
if (!repoDir) { console.error("usage: architecture-deps.mjs <repo-dir>"); process.exit(2); }
const root = resolve(repoDir);

const SKIP_DIRS = new Set([
  "node_modules", "target", "dist", "build", "out", "coverage",
  ".git", ".venv", "venv", "__pycache__", "third_party", "vendor",
  ".mypy_cache", ".pytest_cache", ".ruff_cache", "generated",
]);
const PY_EXT = ".py";
const JS_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
const RUST_EXT = ".rs";

function walk(dir, cb) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".envrc") continue;
    if (SKIP_DIRS.has(e.name)) continue;
    const fp = join(dir, e.name);
    if (e.isDirectory()) walk(fp, cb);
    else cb(fp);
  }
}

function isTestFile(fp) {
  const b = fp.split(sep).pop();
  return /(^|\.)(test|spec)\.[a-z]+$/.test(b) || b.startsWith("test_") || b.endsWith("_test.py");
}
// Tests are counted, not excluded; noted in output.

// ---------- discover JS workspace units ----------
function workspaceNames() {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return pkg.workspaces || [];
  } catch { return []; }
}
function globWorkspaces(pattern) {
  if (!pattern.includes("*")) return [pattern];
  const starIdx = pattern.indexOf("/*");
  const prefix = starIdx === -1 ? null : pattern.slice(0, starIdx);
  const suffix = starIdx === -1 ? null : pattern.slice(starIdx + 2); // e.g. "" or "/src"
  if (prefix === null || pattern.indexOf("*", starIdx + 2) !== -1) return []; // unsupported glob
  let base;
  try { base = readdirSync(join(root, prefix)); } catch { return []; }
  return base.map((d) => `${prefix}/${d}${suffix || ""}`);
}
const jsUnitDirs = [];
for (const pat of workspaceNames()) for (const d of globWorkspaces(pat)) jsUnitDirs.push(d);

const units = new Map(); // name -> {name, path, kind, files, loc, entrypoints:Set, rels:Set}
function addUnit(name, rel, kind) {
  if (!units.has(name)) units.set(name, { name, path: rel, kind, files: 0, loc: 0, entrypoints: new Set(), rels: new Set() });
  return units.get(name);
}
const dirToUnit = new Map(); // relative dir prefix -> unit name
// workspace roots covered by a shorter workspace dir (e.g. apps covers apps/*)
const wsCovered = new Set();
for (const d of jsUnitDirs) {
  const segs = d.split("/");
  for (let i = 1; i < segs.length; i++) wsCovered.add(segs.slice(0, i).join("/"));
}

for (const d of jsUnitDirs) {
  let name = null;
  try { name = JSON.parse(readFileSync(join(root, d, "package.json"), "utf8")).name; } catch {}
  if (!name) continue;
  const u = addUnit(name, d, "npm-workspace");
  dirToUnit.set(d.replace(/\\/g, "/"), name);
}
// nested workspaces (ui-tui/packages/*) must win over their parent
for (const [d, n] of [...dirToUnit.entries()].sort((a, b) => b[0].length - a[0].length)) {
  // keep longest prefix resolution at lookup time instead
}

// ---------- discover Python top-level packages ----------
const topLevel = readdirSync(root, { withFileTypes: true });
const pyUnits = [];
const rootPyFiles = [];
for (const e of topLevel) {
  if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
  const d = join(root, e.name);
  if (wsCovered.has(e.name)) continue; // e.g. apps/, ui-tui/ are npm workspace trees
  const files = readdirSync(d);
  const hasInit = files.includes("__init__.py");
  let pyCount = 0;
  walk(d, (fp) => { if (fp.endsWith(PY_EXT)) pyCount++; });
  if (hasInit || pyCount >= 3) { pyUnits.push(e.name); addUnit(e.name, e.name, "python-package"); }
}
for (const e of topLevel) {
  if (e.isFile() && e.name.endsWith(PY_EXT)) rootPyFiles.push(e.name);
}
if (rootPyFiles.length) addUnit("root", ".", "root-modules");

const unitNames = new Set(units.keys());
const pyUnitNames = new Set(pyUnits);

// resolve an absolute file path to its unit (longest matching prefix)
function unitForFile(abs) {
  let rel = abs.slice(root.length + 1).replace(/\\/g, "/");
  let best = null, bestLen = -1;
  for (const [d, n] of dirToUnit) {
    if ((rel + "/").startsWith(d + "/") && d.length > bestLen) { best = n; bestLen = d.length; }
  }
  if (best) return best;
  const top = rel.split("/")[0];
  if (pyUnitNames.has(top)) return top;
  if (!rel.includes("/")) return "root";
  return null;
}

// ---------- scan sources, count loc, collect imports ----------
const pyImportRe = /^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.,\s]+))/gm;
const jsImportRe = /(?:^|\n)\s*(?:import\s[^'"]*?from\s*|export\s[^'"]*?from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;

function addEdge(fromU, toU) {
  if (fromU === toU || !toU) return;
  const u = units.get(fromU);
  if (u) u.rels.add(toU);
}
const externalCounts = new Map();
const edgesFiles = new Map(); // "from\u0000to" -> count

function bumpEdge(fromU, toU) {
  if (fromU === toU || !fromU || !toU) return;
  addEdge(fromU, toU);
  const k = fromU + "\u0000" + toU;
  edgesFiles.set(k, (edgesFiles.get(k) || 0) + 1);
}
function bumpExternal(name) {
  externalCounts.set(name, (externalCounts.get(name) || 0) + 1);
}

function scanPython(fp, text, fromU) {
  let m;
  pyImportRe.lastIndex = 0;
  while ((m = pyImportRe.exec(text))) {
    const mods = new Set();
    if (m[1]) mods.add(m[1]);
    if (m[2]) for (const part of m[2].split(",")) { const t = part.trim(); if (t) mods.add(t); }
    for (const mod of mods) {
      const topName = mod.split(".")[0];
      if (pyUnitNames.has(topName) || topName === "root" || (!mod.includes(".") && rootPyFiles.includes(topName + ".py"))) {
        bumpEdge(fromU, pyUnitNames.has(topName) ? topName : "root");
      } else if (!mod.startsWith(".")) {
        bumpExternal(topName);
      }
    }
  }
}

function resolveJsSpec(spec, fromAbs, fromUnit) {
  if (spec.startsWith(".")) {
    const abs = resolve(dirname(fromAbs), spec);
    const base = [abs, abs + ".ts", abs + ".tsx", abs + ".js", abs + ".mjs", abs + ".cjs",
      join(abs, "index.ts"), join(abs, "index.tsx"), join(abs, "index.js"), join(abs, "index.mjs")];
    let found = abs;
    for (const b of base) { try { if (statSync(b).isFile()) { found = b; break; } } catch {} }
    const toU = unitForFile(found);
    return toU && toU !== fromUnit ? toU : null;
  }
  // bare specifier: map workspace package names
  if (dirToUnit.size) {
    for (const [d, n] of dirToUnit) {
      if (n === spec) return n;
      try {
        const pkgName = JSON.parse(readFileSync(join(root, d, "package.json"), "utf8")).name;
        if (pkgName === spec) return n;
      } catch {}
    }
  }
  return null; // external
}

function scanJs(fp, text, fromU, specToUnitCache) {
  let m;
  jsImportRe.lastIndex = 0;
  while ((m = jsImportRe.exec(text))) {
    const spec = m[1];
    const toU = specToUnitCache(spec, fp, fromU);
    if (toU) bumpEdge(fromU, toU);
    else if (!spec.startsWith(".")) {
      // bare npm package: take name up to first path segment (@scope/pkg)
      const parts = spec.split("/");
      bumpExternal(parts[0].startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
    }
  }
}

// entrypoint heuristics
function maybeEntrypoint(rel) {
  const b = rel.split(sep).pop();
  if (/^(__main__|main|index|cli|app)\.(py|ts|tsx|js|mjs)$/.test(b)) return rel;
  return null;
}

walk(root, (fp) => {
  const isPy = fp.endsWith(PY_EXT);
  const isJs = JS_EXTS.some((x) => fp.endsWith(x));
  const isRs = fp.endsWith(RUST_EXT);
  if (!isPy && !isJs && !isRs) return;
  const fromU = unitForFile(fp);
  if (!fromU) return;
  let text;
  try { text = readFileSync(fp, "utf8"); } catch { return; }
  const u = units.get(fromU);
  u.files++;
  u.loc += text.split("\n").length;
  const rel = fp.slice(root.length + 1);
  const ep = maybeEntrypoint(rel);
  if (ep) u.entrypoints.add(rel);

  if (isPy) scanPython(fp, text, fromU);
  else if (isJs) {
    const cache = new Map();
    scanJs(fp, text, fromU, (spec, abs, fu) => {
      if (!cache.has(spec)) cache.set(spec, resolveJsSpec(spec, join(root, rel), fu));
      return cache.get(spec);
    });
  }
});

// ---------- cycles: Tarjan SCC on unit graph ----------
const idx = new Map(), low = new Map(), onstk = new Map(), stk = [], sccs = [];
let counter = 0;
function strongconnect(v) {
  idx.set(v, counter); low.set(v, counter); counter++;
  stk.push(v); onstk.set(v, true);
  for (const w of units.get(v).rels) {
    if (!units.has(w)) continue;
    if (!idx.has(w)) { strongconnect(w); low.set(v, Math.min(low.get(v), low.get(w))); }
    else if (onstk.get(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
  }
  if (low.get(v) === idx.get(v)) {
    const scc = [];
    for (;;) { const w = stk.pop(); onstk.set(w, false); scc.push(w); if (w === v) break; }
    if (scc.length > 1) sccs.push(scc.sort());
  }
}
for (const name of [...units.keys()].sort()) if (!idx.has(name)) strongconnect(name);

// ---------- assemble ----------
const sortedUnits = [...units.values()]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((u) => ({
    name: u.name, path: u.path, kind: u.kind, files: u.files, loc: u.loc,
    entrypoints: [...u.entrypoints].sort(),
  }));
const edges = [...edgesFiles.entries()]
  .map(([k, count]) => { const [from, to] = k.split("\u0000"); return { from, to, count }; })
  .sort((a, b) => a.from.localeCompare(b.to === undefined ? "" : b.from) || a.to.localeCompare(b.to) || a.count - b.count || a.from.localeCompare(b.from));
// deterministic sort: by from, then to
edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.count - b.count);
const external_top = [...externalCounts.entries()]
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  .slice(0, 25)
  .map(([name, count]) => ({ name, count }));

const notes = [
  "Units = npm workspaces from root package.json (apps/*, ui-tui, ui-tui/packages/*, web, tests-js) plus Python top-level packages (dirs with __init__.py or >=3 .py files) and a synthetic 'root' unit for loose top-level .py modules (run_agent.py, hermes_*.py, toolsets.py, ...).",
  "Test files ARE included in files/loc counts (tests/, evals/, scripts/, *test*, *.spec.*); no exclusion was applied.",
  "Skipped directories: node_modules, target, dist, build, out, coverage, .git, .venv, venv, __pycache__, third_party, vendor, caches, generated.",
  "Non-source extensions (json, md, yaml, lock files) are not counted. Rust sources under apps/desktop/src-tauri are counted as files but their cargo imports are not tracked as edges (no Cargo workspace at repo root).",
  "Python edges: 'import X' / 'from X import' resolved by top-level module name to a unit; root-level loose modules resolve to the 'root' unit. Relative imports never cross unit boundaries.",
  "JS/TS edges: import/export-from/dynamic import/require; relative specifiers resolved to a file and attributed to the containing unit when crossing a unit boundary; bare specifiers matched against workspace package names (@hermes/*, hermes-tui), else counted external.",
  "Edge count = number of import statements per (from,to) unit pair; cycles = Tarjan SCCs of size > 1 over the unit graph.",
  "external_top counts non-unit imports: Python stdlib modules (e.g. __future__, unittest) and TS path aliases (e.g. @/store) are counted as external because they resolve outside the repo units.",
];

const out = {
  command: "node /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/hermes-agent/architecture-deps.mjs /tmp/ragna-github-research/hermes-agent",
  cycles: sccs,
  edges,
  external_top,
  notes,
  repo: REPO,
  sha: SHA,
  units: sortedUnits,
};
console.log(JSON.stringify(out, null, 2));
