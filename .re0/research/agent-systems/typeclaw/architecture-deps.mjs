#!/usr/bin/env node
// Deterministic static dependency scan for typeclaw/typeclaw.
// Reads files as text only; never imports or executes repository code.
// Usage: node architecture-deps.mjs <repoPath> [outPath]
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative, dirname, resolve, sep } from "node:path";

const repoPath = resolve(process.argv[2]);
const outPath = process.argv[3] || null;

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "target", "coverage",
  ".next", ".turbo", ".cache", "vendored", "third_party", "__fixtures__",
]);
const SRC_EXT = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

// Collect source files (relative paths, posix separators), deterministic order.
function walk(dir, acc) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return acc;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, acc);
    } else if (e.isFile() && SRC_EXT.has(e.name.slice(e.name.lastIndexOf(".")))) {
      acc.push(full);
    }
  }
  return acc;
}
const allFiles = walk(repoPath, []).sort();

// ---- Units: src/<dir> domains, plus docs and scripts top-level roots ----
const units = new Map(); // name -> {path, kind, files:0, loc:0, entrypoints:Set}
function unitFor(relFile) {
  const parts = relFile.split(sep);
  if (parts[0] === "src" && parts.length > 2) return parts[1];
  if (parts[0] === "docs" || parts[0] === "scripts") return parts[0];
  return null; // ignore stray files (none expected)
}
function getUnit(name) {
  if (!units.has(name)) {
    const path = name === "docs" || name === "scripts" ? name : `src/${name}`;
    const kind = name === "docs" ? "docs-app" : name === "scripts" ? "tooling" : "source-domain";
    units.set(name, { name, path, kind, files: 0, loc: 0, entrypoints: new Set() });
  }
  return units.get(name);
}

const fileUnits = new Map(); // abs file -> unit name
for (const f of allFiles) {
  const rel = relative(repoPath, f);
  const u = unitFor(rel);
  if (!u) continue;
  const unit = getUnit(u);
  unit.files++;
  unit.loc += readFileSync(f, "utf8").split("\n").length;
  fileUnits.set(f, u);
  const base = rel.split("/").pop();
  if (/^index\.(ts|tsx|js|mjs)$/.test(base)) unit.entrypoints.add(rel);
}
// package.json-declared entrypoints (bin + exports), read as text/JSON.
const pkg = JSON.parse(readFileSync(join(repoPath, "package.json"), "utf8"));
for (const p of [pkg.bin && pkg.bin.typeclaw, pkg.exports && pkg.exports["./plugin"]]) {
  if (typeof p === "string") {
    const abs = resolve(repoPath, p);
    const u = fileUnits.get(abs);
    if (u) units.get(u).entrypoints.add(relative(repoPath, abs));
  }
}

// ---- Import extraction (text regexes; no code execution) ----
const IMPORT_RE = /(?:\bimport\s+(?:[\s\S]*?\sfrom\s*)?|\bexport\s+[\s\S]*?\sfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)["']([^"']+)["']/g;

const edgeCounts = new Map(); // "from\u0000to" -> count
const extCounts = new Map(); // pkg name -> count
let selfPkgCount = 0;

// tsconfig.json path aliases (e.g. "@/*": ["./src/*"]), parsed as JSON-with-comments stripped.
const aliases = [];
try {
  const ts = readFileSync(join(repoPath, "tsconfig.json"), "utf8").replace(/\/\/[^\n"]*/g, "").replace(/\/(?!\*)[^\n"/]*\/(?!\*)/g, "");
  const paths = JSON.parse(ts).compilerOptions?.paths || {};
  for (const [pattern, targets] of Object.entries(paths)) {
    const star = pattern.includes("*");
    const prefix = star ? pattern.slice(0, pattern.indexOf("*")) : pattern;
    for (const t of targets) {
      const tStar = t.includes("*");
      const tPrefix = tStar ? t.slice(0, t.indexOf("*")) : t;
      aliases.push({ prefix, tPrefix, star, tStar });
    }
  }
} catch { /* no tsconfig or unparseable; aliases stay empty */ }

function resolveRelative(spec, fromFile) {
  const base = resolve(dirname(fromFile), spec);
  for (const suf of RESOLVE_SUFFIXES) {
    const cand = base + suf;
    if (fileUnits.has(cand)) return cand;
  }
  for (const suf of RESOLVE_SUFFIXES) {
    const cand = join(base, "index" + suf);
    if (fileUnits.has(cand)) return cand;
  }
  return null;
}
function resolveAlias(spec) {
  for (const a of aliases) {
    if (a.star ? spec.startsWith(a.prefix) : spec === a.prefix) {
      const rest = a.star ? spec.slice(a.prefix.length) : "";
      const target = resolve(repoPath, a.tPrefix + rest);
      for (const suf of RESOLVE_SUFFIXES) {
        if (fileUnits.has(target + suf)) return target + suf;
        if (fileUnits.has(join(target, "index" + suf))) return join(target, "index" + suf);
      }
    }
  }
  return null;
}
function resolveSelfPkg(spec) {
  // "typeclaw/..." or "typeclaw" mapped through src layout.
  const rest = spec === pkg.name ? "" : spec.startsWith(pkg.name + "/") ? spec.slice(pkg.name.length + 1) : null;
  if (rest === null) return null;
  selfPkgCount++;
  const target = rest ? join(repoPath, "src", rest) : join(repoPath, "src", "cli", "index.ts");
  for (const suf of RESOLVE_SUFFIXES) {
    if (fileUnits.has(target + suf)) return target + suf;
    if (fileUnits.has(join(target, "index" + suf))) return join(target, "index" + suf);
  }
  return null;
}
function extName(spec) {
  if (spec.startsWith("node:")) return spec; // keep node: builtins distinct
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

for (const f of allFiles) {
  const fromUnit = fileUnits.get(f);
  if (!fromUnit) continue;
  const text = readFileSync(f, "utf8");
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1];
    if (spec.startsWith(".")) {
      const target = resolveRelative(spec, f) || resolveAlias(spec);
      if (target) {
        const toUnit = fileUnits.get(target);
        if (toUnit && toUnit !== fromUnit) {
          const k = fromUnit + "\u0000" + toUnit;
          edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
        }
      }
    } else {
      const target = resolveSelfPkg(spec) || resolveAlias(spec);
      if (target) {
        const toUnit = fileUnits.get(target);
        if (toUnit && toUnit !== fromUnit) {
          const k = fromUnit + "\u0000" + toUnit;
          edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
        }
      } else {
        const name = extName(spec);
        extCounts.set(name, (extCounts.get(name) || 0) + 1);
      }
    }
  }
}

// ---- Cycles: Tarjan SCC over the unit graph ----
const adj = new Map();
for (const name of units.keys()) adj.set(name, new Set());
for (const k of edgeCounts.keys()) {
  const [a, b] = k.split("\u0000");
  adj.get(a).add(b);
}
let idx = 0;
const index = new Map(), low = new Map(), stack = [], onStack = new Set(), sccs = [];
function strongconnect(v) {
  index.set(v, idx); low.set(v, idx); idx++;
  stack.push(v); onStack.add(v);
  for (const w of [...adj.get(v)].sort()) {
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
for (const v of [...units.keys()].sort()) if (!index.has(v)) strongconnect(v);
sccs.sort((a, b) => a.join(",").localeCompare(b.join(",")));

// ---- Assemble output (all keys and arrays sorted) ----
const out = {
  command: `node ${import.meta.url.replace("file://", "").replace(/^.*architecture-deps\.mjs$/, "/Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/typeclaw/architecture-deps.mjs")} ${repoPath}`,
  cycles: sccs,
  edges: [...edgeCounts.entries()]
    .map(([k, count]) => { const [from, to] = k.split("\u0000"); return { count, from, to }; })
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
  external_top: [...extCounts.entries()]
    .map(([name, count]) => ({ count, name }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 25),
  notes: [
    "Single npm package (no package.json workspaces, no pnpm-workspace.yaml, no Cargo/Python workspaces).",
    "Units chosen as the 43 src/<domain> directories plus the docs (Next.js site) and scripts top-level roots; this yields unit-level architecture granularity in the 5-60 range.",
    "Counts include *.test.ts test files (tests not excluded); __fixtures__ directories are skipped.",
    "Skipped directories: node_modules, dist, build, out, target, coverage, .next, .turbo, .cache, vendored, third_party.",
    "Edges are import/export-from/require/dynamic-import specifiers resolving to a file in another unit: relative paths, tsconfig.json path aliases (e.g. '@/*' -> './src/*'), or bare 'typeclaw/...' self-package imports.",
    `Self-package 'typeclaw...' imports found: ${selfPkgCount}.`,
    "loc counts lines of source files (ts/tsx/js/jsx/mjs/cjs), read as text; comments included.",
    "Entry points: index.(ts|tsx|js|mjs) files plus package.json bin and exports targets.",
  ],
  repo: "typeclaw/typeclaw",
  sha: (() => {
    // Read .git/HEAD + ref as text (no subprocess), fall back to packed-refs.
    try {
      const head = readFileSync(join(repoPath, ".git", "HEAD"), "utf8").trim();
      const m = head.match(/^ref:\s*(.+)$/);
      if (m) return readFileSync(join(repoPath, ".git", m[1]), "utf8").trim();
      return head;
    } catch { return ""; }
  })(),
  units: [...units.values()]
    .map((u) => ({
      entrypoints: [...u.entrypoints].sort(),
      files: u.files,
      kind: u.kind,
      loc: u.loc,
      name: u.name,
      path: u.path,
    }))
    .sort((a, b) => a.name.localeCompare(b.name)),
};
out.command = `node /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/typeclaw/architecture-deps.mjs ${repoPath}`;

const json = JSON.stringify(out, null, 2) + "\n";
if (outPath) {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, json);
} else {
  process.stdout.write(json);
}
