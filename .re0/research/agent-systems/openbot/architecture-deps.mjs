#!/usr/bin/env node
// Static dependency-graph scanner for nightly-labs/openbot.
// Reads files as text only; never imports or executes repository code.
// Usage: node architecture-deps.mjs <repo-root>
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve, relative, dirname, posix } from "node:path";

const repo = resolve(process.argv[2]);
if (!existsSync(join(repo, "package.json"))) {
  console.error("FAIL: not a repo root (no package.json): " + repo);
  process.exit(1);
}

const OUT_UNITS = new Set(); // unit names
const units = []; // {name, path, kind, names:Set, dir}
const edgeCounts = new Map(); // "from\u0000to" -> count
const externalCounts = new Map();

const SKIP_DIRS = new Set([
  "node_modules", "dist", "build", "out", "out-dev-app", "target", "vendor",
  "coverage", ".git", ".next", ".turbo", ".cache", "resources", "patches",
  "ios", "android", "__pycache__", ".venv", "venv", "gen", "generated",
]);
const SRC_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const TEST_RE = /(\.test\.|\.spec\.|\.e2e\.|\.d\.ts$)/;

// ---------- discover workspace units ----------
function listDirs(globBase) {
  const dir = join(repo, globBase);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((d) => {
    const p = join(dir, d);
    return statSync(p).isDirectory() && existsSync(join(p, "package.json"));
  }).map((d) => join(globBase, d));
}

const pkgJson = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
let wsGlobs = [];
if (pkgJson.workspaces) {
  const w = pkgJson.workspaces;
  wsGlobs = Array.isArray(w) ? w : w.packages || [];
}
const pnpmWs = join(repo, "pnpm-workspace.yaml");
if (existsSync(pnpmWs)) {
  const text = readFileSync(pnpmWs, "utf8");
  for (const m of text.matchAll(/['"]?([^'"\n#]+)['"]?\s*#/g)) wsGlobs.push(m[1].trim());
}
const wsDirs = [];
for (const g of wsGlobs) {
  if (g.includes("*")) {
    const base = g.replace(/\*.*$/, "").replace(/\/$/, "");
    wsDirs.push(...listDirs(base));
  } else if (existsSync(join(repo, g, "package.json"))) {
    wsDirs.push(g);
  }
}

for (const rel of wsDirs) {
  let name = rel;
  try { name = JSON.parse(readFileSync(join(repo, rel, "package.json"), "utf8")).name || rel; } catch {}
  units.push({ name, dir: rel, kind: "workspace-package", names: new Set([name, rel]) });
}
// top-level source roots that are not packages: subdirs of src/
const srcDir = join(repo, "src");
if (existsSync(srcDir)) {
  for (const d of readdirSync(srcDir)) {
    const p = join("src", d);
    if (!statSync(join(srcDir, d)).isDirectory()) continue;
    if (units.some((u) => u.dir === p)) continue;
    units.push({ name: "src/" + d, dir: p, kind: "source-root", names: new Set(["src/" + d, p, d]) });
  }
}
for (const u of units) OUT_UNITS.add(u.name);
if (units.length < 5 || units.length > 60) {
  console.error(`FAIL: unit count ${units.length} outside 5-60`);
  process.exit(1);
}

// ---------- collect source files ----------
function walk(dir, base, acc) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".well-known") continue;
    const full = join(dir, e.name);
    const rel = relative(base, full).split("\\").join("/");
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, base, acc);
    } else if (SRC_EXT.has(posix.extname(e.name)) && !rel.includes("/gen/") && !rel.includes("/generated/")) {
      acc.push({ rel, full });
    }
  }
}

// ---------- import extraction (text scan, regex) ----------
const IMPORT_RE = /\b(?:import|export)\s+(?:[\s\S]*?\sfrom\s*)?["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\.meta\.resolve\s*\(\s*["']([^"']+)["']/g;

const unitAliases = new Map(); // unit.name -> [{prefix, targetAbs}]
for (const u of units) {
  const tsPath = join(repo, u.dir, "tsconfig.json");
  if (!existsSync(tsPath)) continue;
  try {
    const txt = readFileSync(tsPath, "utf8");
    const block = txt.match(/"paths"\s*:\s*\{([^{}]*)\}/);
    const als = [];
    if (block) {
      for (const m of block[1].matchAll(/"((?:[^"\\]|\\.)*)"\s*:\s*\[\s*"((?:[^"\\]|\\.)*)"/g)) {
        als.push({ prefix: m[1].replace(/\*$/, ""), targetAbs: resolve(repo, u.dir, m[2].replace(/\*$/, "")) });
      }
    }
    if (als.length) unitAliases.set(u.name, als);
  } catch {}
}

function unitForPackage(spec) {
  for (const u of units) if (u.names.has(spec)) return u;
  return null;
}
function unitForRel(fromUnit, spec) {
  const abs = resolve(repo, fromUnit.dir, spec);
  const rel = relative(repo, abs).split("\\").join("/");
  for (const u of units) {
    if (u === fromUnit) continue;
    if (rel === u.dir || rel.startsWith(u.dir + "/")) return u;
  }
  return null;
}

for (const u of units) {
  const files = [];
  walk(join(repo, u.dir), join(repo, u.dir), files);
  u.fileCount = files.length;
  u.testFiles = files.filter((f) => TEST_RE.test(f.rel)).length;
  u.loc = 0;
  for (const f of files) {
    let text;
    try { text = readFileSync(f.full, "utf8"); } catch { continue; }
    u.loc += text.split("\n").length;
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[1] || m[2] || m[3] || m[4];
      if (!spec) continue;
      let target = null;
      if (spec.startsWith(".") || spec.startsWith("#")) {
        target = unitForRel(u, spec);
      } else {
        const parts = spec.split("/");
        const bare = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
        target = unitForPackage(bare);
        if (!target) {
          // tsconfig path alias: resolve to repo-relative dir, map to unit
          const als = unitAliases.get(u.name) || [];
          for (const a of als) {
            if (spec.startsWith(a.prefix)) {
              const abs = resolve(a.targetAbs, spec.slice(a.prefix.length));
              const rel = relative(repo, abs).split("\\").join("/");
              target = units.find((x) => x !== u && (rel === x.dir || rel.startsWith(x.dir + "/"))) || null;
              break;
            }
          }
        }
        if (!target && (unitAliases.get(u.name) || []).some((a) => spec.startsWith(a.prefix))) {
          continue; // tsconfig alias resolved within the same unit: self-import
        }
        if (!target) {
          externalCounts.set(bare, (externalCounts.get(bare) || 0) + 1);
          continue;
        }
      }
      if (target && target !== u) {
        const key = u.name + "\u0000" + target.name;
        edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
      }
    }
  }
}

// ---------- edges, cycles (Tarjan SCC) ----------
const nameToUnit = new Map(units.map((u) => [u.name, u]));
const edges = [...edgeCounts.entries()]
  .map(([k, count]) => { const [from, to] = k.split("\u0000"); return { from, to, count }; })
  .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

const adj = new Map(units.map((u) => [u.name, new Set()]));
for (const e of edges) adj.get(e.from).add(e.to);

const index = new Map(), low = new Map(), onStack = new Set(), stack = [];
const cycles = [];
let counter = 0;
function strongconnect(v) {
  index.set(v, counter); low.set(v, counter); counter++;
  stack.push(v); onStack.add(v);
  for (const w of adj.get(v)) {
    if (!index.has(w)) { strongconnect(w); low.set(v, Math.min(low.get(v), low.get(w))); }
    else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
  }
  if (low.get(v) === index.get(v)) {
    const comp = [];
    let w;
    do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
    if (comp.length > 1) cycles.push(comp.sort());
  }
}
for (const u of units) if (!index.has(u.name)) strongconnect(u.name);
cycles.sort((a, b) => a[0].localeCompare(b[0]));

const external_top = [...externalCounts.entries()]
  .map(([name, count]) => ({ name, count }))
  .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  .slice(0, 25);

const result = {
  repo: "nightly-labs/openbot",
  sha: "5a3d08067ccda426ca16b05830ba5030f1555110",
  command: "node /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/openbot/architecture-deps.mjs /Users/devkade/src/lab/supervisor-bot/openbot",
  units: units
    .map((u) => ({
      name: u.name, path: u.dir, kind: u.kind,
      files: u.fileCount, loc: u.loc,
      entrypoints: entrypointsFor(u),
    }))
    .sort((a, b) => a.name.localeCompare(b.name)),
  edges,
  cycles,
  external_top,
  notes: [
    "Units are the 13 bun/npm workspace packages (apps/*, packages/*, remote/api from root package.json workspaces) plus the 4 non-package top-level source roots under src/ (main, preload, renderer, backend); this granularity yields " + units.length + " units.",
    "files/loc count all JS/TS source files (.ts/.tsx/.js/.jsx/.mjs/.cjs) in each unit including test files (*.test.*, *.spec.*, *.e2e.*); test file counts per unit are not excluded.",
    "Skipped directories: node_modules, dist, build, out, out-dev-app, target, vendor, coverage, resources, patches, dot-dirs, and any path segment named gen/ or generated/ (treats generated files as excluded).",
    "Edges count static and dynamic import/require/export-from/import.meta.resolve specifiers resolved to another unit by package name (with or without subpath), workspace-relative dir name, or relative path crossing a unit boundary; self-imports within a unit are not edges; src/* units have no package name and are resolved by relative path only.",
    "Bare specifiers not matching any unit are counted as external, except tsconfig compilerOptions.paths aliases (e.g. apps/mobile `@/*` -> `./src/*`) which are resolved against their mapping; aliases resolving inside the same unit are self-imports and not edges; external_top is the top 25 by import-statement count.",
    "scripts/ and tools/ are single-directory script collections without workspace package.json files (except scripts/team-webrtc-live-smoke-app, which is not listed in workspaces) and are therefore not separate units.",
    "Cycles are Tarjan strongly connected components of size > 1 over the unit-level edge graph.",
  ],
};

function entrypointsFor(u) {
  const eps = [];
  const pkgPath = join(repo, u.dir, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const p = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (typeof p.main === "string") eps.push(p.main);
      if (typeof p.module === "string") eps.push(p.module);
      if (p.exports && typeof p.exports === "object") {
        for (const v of Object.values(p.exports)) {
          if (typeof v === "string") eps.push(v);
          else if (v && typeof v === "object") for (const s of Object.values(v)) if (typeof s === "string") eps.push(s);
        }
      }
      if (typeof p.bin === "string") eps.push(p.bin);
      else if (p.bin && typeof p.bin === "object") for (const s of Object.values(p.bin)) if (typeof s === "string") eps.push(s);
    } catch {}
  }
  if (u.dir.startsWith("src/")) {
    for (const cand of ["index.ts", "main.ts", "index.tsx"]) {
      if (existsSync(join(repo, u.dir, cand))) eps.push(cand);
    }
  }
  return [...new Set(eps)].sort();
}

const sorted = {};
for (const k of Object.keys(result).sort()) sorted[k] = result[k];
process.stdout.write(JSON.stringify(sorted, null, 2) + "\n");
