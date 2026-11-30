#!/usr/bin/env node
// Deterministic static dependency-graph scan for a JS/TS pnpm/npm workspace repo.
// Reads files as text only; never imports or executes repository code.
// Usage: node architecture-deps.mjs <repo-root>
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, resolve, dirname, relative, sep } from "node:path";

const repo = resolve(process.argv[2]);
if (!existsSync(join(repo, "package.json"))) {
  console.error("not a repo root (no package.json): " + repo);
  process.exit(1);
}

// ---------- 1. discover units from pnpm-workspace.yaml / package.json workspaces ----------
const SKIP_DIRS = new Set([
  "node_modules", "dist", "build", "out", ".next", ".nuxt", ".output",
  "coverage", "target", "vendored", "third_party", ".turbo", ".cache", ".git",
]);
const SRC_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

function parseWorkspaceGlobs() {
  const globs = [];
  const pnpmWs = join(repo, "pnpm-workspace.yaml");
  if (existsSync(pnpmWs)) {
    for (const line of readFileSync(pnpmWs, "utf8").split("\n")) {
      const m = line.match(/^\s*-\s*"?'?([^"'\s#]+)"?'?/);
      if (m && m[1]) globs.push(m[1]);
    }
  }
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  for (const g of pkg.workspaces || []) {
    if (typeof g === "string" && g.includes("*")) globs.push(g);
    else if (g && Array.isArray(g.packages)) for (const x of g.packages) if (x.includes("*")) globs.push(x);
  }
  return globs;
}

function globDirs(glob) {
  // supports "apps/*" style single-star prefixes only (enough for this repo)
  const parts = glob.split("/");
  const starIdx = parts.indexOf("*");
  if (starIdx === -1) return existsSync(join(repo, glob)) ? [glob] : [];
  const base = join(repo, ...parts.slice(0, starIdx));
  if (!existsSync(base)) return [];
  return readdirSync(base).filter((d) => {
    const p = join(base, d);
    return statSync(p).isDirectory() && existsSync(join(p, "package.json"));
  }).map((d) => [...parts.slice(0, starIdx), d, ...parts.slice(starIdx + 1)].join("/"));
}

const unitDirs = [];
for (const g of parseWorkspaceGlobs()) for (const d of globDirs(g)) unitDirs.push(d);
unitDirs.sort();

const units = unitDirs.map((dir) => {
  const pkg = JSON.parse(readFileSync(join(repo, dir, "package.json"), "utf8"));
  const entrypoints = new Set();
  for (const v of [pkg.main, pkg.module, pkg.bin, ...(Array.isArray(pkg.bin) ? [] : pkg.bin ? Object.values(pkg.bin) : [])]) {
    if (typeof v === "string" && !v.includes("*")) entrypoints.add(v);
  }
  for (const v of Object.values(pkg.exports || {})) {
    if (typeof v === "string") entrypoints.add(v);
    else if (v && typeof v === "object") for (const x of Object.values(v)) if (typeof x === "string") entrypoints.add(x);
  }
  return {
    name: pkg.name || dir,
    dir,
    entrypoints: [...entrypoints].sort(),
  };
});
const byName = new Map(units.map((u) => [u.name, u]));
const dirToUnit = new Map(units.map((u) => [u.dir, u]));

// ---------- 2. walk source files per unit ----------
function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      yield* walk(p);
    } else if (e.isFile() && SRC_EXT.has(e.name.slice(e.name.lastIndexOf(".")))) {
      yield p;
    }
  }
}

const IMPORT_RE = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["']([^"']+)["']/g;

const edgeMap = new Map(); // "from\u0000to" -> count
const extMap = new Map();

for (const u of units) {
  const absDir = join(repo, u.dir);
  u.files = 0; u.loc = 0;
  for (const f of walk(absDir)) {
    const text = readFileSync(f, "utf8");
    u.files += 1;
    u.loc += text.split("\n").length;
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[1];
      if (spec.startsWith(".")) {
        const target = resolve(dirname(f), spec);
        const rel = relative(repo, target);
        // normalize extensionless / index imports to nearest existing file dir
        let unitDir = null;
        for (const cand of [rel, rel.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/, ""), rel + "/index", rel.replace(/\/index$/, "")]) {
          for (const d of unitDirs) {
            if (cand === d || cand.startsWith(d + "/")) { unitDir = d; break; }
          }
          if (unitDir) break;
        }
        if (unitDir && unitDir !== u.dir) {
          const to = dirToUnit.get(unitDir).name;
          const k = u.name + "\u0000" + to;
          edgeMap.set(k, (edgeMap.get(k) || 0) + 1);
        }
      } else if (byName.has(spec) || byName.has(spec.split("/").slice(0, 2).join("/"))) {
        const name = byName.has(spec) ? spec : spec.split("/").slice(0, 2).join("/");
        const k = u.name + "\u0000" + name;
        edgeMap.set(k, (edgeMap.get(k) || 0) + 1);
      } else if (!spec.startsWith("node:") && !spec.startsWith("@rakazo/")) {
        const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
        extMap.set(name, (extMap.get(name) || 0) + 1);
      }
    }
  }
}

// ---------- 3. cycles: strongly connected components (Tarjan, iterative) ----------
const adj = new Map(units.map((u) => [u.name, []]));
for (const k of edgeMap.keys()) {
  const [f, t] = k.split("\u0000");
  if (adj.has(f) && adj.has(t) && f !== t) adj.get(f).push(t);
}
const index = new Map(), low = new Map(), onStack = new Set(), stack = [];
let counter = 0;
const sccs = [];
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
    if (comp.length > 1) sccs.push(comp.sort());
  }
}
for (const u of units) if (!index.has(u.name)) strongconnect(u.name);
sccs.sort((a, b) => a.join(",").localeCompare(b.join(",")));

// ---------- 4. assemble output (sorted keys, no timestamps) ----------
function sortedObj(obj) {
  const o = {};
  for (const k of Object.keys(obj).sort()) o[k] = obj[k];
  return o;
}
const out = {
  command: "node architecture-deps.mjs <checkout>",
  cycles: sccs,
  edges: [...edgeMap.entries()]
    .map(([k, count]) => { const [from, to] = k.split("\u0000"); return { count, from, to }; })
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
    .map((e) => sortedObj(e)),
  external_top: [...extMap.entries()]
    .map(([name, count]) => ({ count, name }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 25)
    .map((e) => sortedObj(e)),
  notes: [
    "Units are pnpm workspace packages declared in pnpm-workspace.yaml (apps/*, packages/*, infra/sandboxes/supervisor, infra/updater); package name is the unit name.",
    "files/loc count .ts/.tsx/.js/.jsx/.mjs/.cjs source files including tests; no test exclusion applied.",
    "Skipped when scanning: node_modules, dist, build, out, .next, coverage, target, vendored, third_party, .turbo, .cache, .git directories.",
    "Edges count import/from, dynamic import(), and require() specifiers resolving to another unit by package name, or a relative path crossing a unit boundary.",
    "Cycles are Tarjan SCCs of size > 1 over unit-level edges.",
    "Deterministic scan: sorted output, no timestamps; files are read as text only, repo code is never imported or executed.",
  ],
  repo: "elie222/rakazo",
  sha: readFileSync(join(repo, ".git", "HEAD"), "utf8").length > 0 ? gitSha(repo) : "",
  units: units
    .map((u) => sortedObj({
      entrypoints: u.entrypoints,
      files: u.files,
      kind: "workspace-package",
      loc: u.loc,
      name: u.name,
      path: u.dir,
    }))
    .sort((a, b) => a.name.localeCompare(b.name)),
};

function gitSha(dir) {
  // read git refs without executing git
  const head = readFileSync(join(dir, ".git", "HEAD"), "utf8").trim();
  if (!head.startsWith("ref: ")) return head;
  const refPath = join(dir, ".git", head.slice(5));
  try { return readFileSync(refPath, "utf8").trim(); }
  catch {
    const packed = readFileSync(join(dir, ".git", "packed-refs"), "utf8");
    for (const line of packed.split("\n")) if (line.endsWith(" " + head.slice(5))) return line.split(" ")[0];
    return "";
  }
}

console.log(JSON.stringify(sortedObj(out), null, 2));
