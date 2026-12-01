#!/usr/bin/env node
// Static dependency scanner for milind-soni/OpenMausBot.
// Reads files as text only; never imports or executes repository code.
// Usage: node architecture-deps.mjs <path-to-openmausbot-checkout>
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, dirname, sep, basename } from "node:path";

const REPO = "milind-soni/OpenMausBot";
const EXPECTED_SHA = "7e28ea4174e1bd8e23175293862f011c469eb453";
const SRC_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "dist-companion", "third_party",
  "coverage", "public", ".pnpm-store", "locales", "assets",
]);
const LANG_DIRS = new Set(["locales", "assets"]);

const root = resolve(process.argv[2] || ".");
if (!existsSync(join(root, "package.json"))) {
  console.error(`FAIL: not a checkout root (no package.json): ${root}`);
  process.exit(1);
}
const sha = (() => {
  // Read .git HEAD without executing git. Supports detached HEAD and gitdir files.
  try {
    let gitDir = join(root, ".git");
    if (!statSync(gitDir).isDirectory()) {
      gitDir = resolve(root, readFileSync(gitDir, "utf8").match(/gitdir:\s*(.+)/)[1].trim());
    }
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    const m = head.match(/^ref:\s+(.+)$/);
    if (m) return readFileSync(join(gitDir, m[1]), "utf8").trim();
    return head;
  } catch {
    return "";
  }
})();
if (sha !== EXPECTED_SHA) {
  console.error(`FAIL: SHA mismatch. Expected ${EXPECTED_SHA}, got ${sha || "<unreadable>"}`);
  process.exit(1);
}

// ---- unit discovery -------------------------------------------------------
// Workspace packages from pnpm-workspace.yaml (literal paths only), then split
// the root app "." into top-level source roots so granularity lands in 5-60.
const units = []; // {name, relRoot, kind, pkgName}
function addUnit(name, relRoot, kind, pkgName) {
  if (units.some((u) => u.relRoot === relRoot)) return;
  units.push({ name, relRoot, kind, pkgName });
}
const wsYaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
const wsPkgs = [];
let inPackages = false;
for (const line of wsYaml.split("\n")) {
  if (/^packages:\s*$/.test(line)) { inPackages = true; continue; }
  if (inPackages) {
    const m = line.match(/^\s*-\s+"?([^"#]+)"?\s*$/);
    if (m) wsPkgs.push(m[1].trim().replace(/\/\*$/, ""));
    else if (!/^\s*#/.test(line) && line.trim() && !/^\s+-/.test(line)) inPackages = false;
  }
}
for (const p of wsPkgs) {
  if (p === ".") continue;
  const name = p;
  const abs = join(root, p);
  let pkgName = null;
  try { pkgName = JSON.parse(readFileSync(join(abs, "package.json"), "utf8")).name || null; } catch {}
  addUnit(name, p, "workspace-package", pkgName);
}
// Top-level source roots of the root workspace package.
for (const d of ["src", "server", "electron", "companion", "shared", "enterprise", "evals", "scripts", "cloudflare/composio-broker"]) {
  if (statSync(join(root, d), { throwIfNoEntry: false })?.isDirectory()) {
    let pkgName = null;
    try { pkgName = JSON.parse(readFileSync(join(root, d, "package.json"), "utf8")).name || null; } catch {}
    const kind = pkgName ? "workspace-package" : "source-root";
    addUnit(d, d, kind, pkgName);
  }
}
units.sort((a, b) => a.name.localeCompare(b.name));

// ---- file collection ------------------------------------------------------
function walk(dir, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || LANG_DIRS.has(e.name)) continue;
      walk(full, out);
    } else if (e.isFile() && SRC_EXT.has(
      e.name.slice(e.name.lastIndexOf(".")) || ""
    )) {
      out.push(full);
    }
  }
}
const unitOf = (absFile) => {
  const rel = relative(root, absFile);
  let best = null;
  for (const u of units) {
    if (rel === u.relRoot || rel.startsWith(u.relRoot + sep)) {
      if (!best || u.relRoot.length > best.relRoot.length) best = u;
    }
  }
  return best;
};
const filesByUnit = new Map();
for (const u of units) {
  const files = [];
  walk(join(root, u.relRoot), files);
  filesByUnit.set(u.name, files);
}

// ---- import extraction ----------------------------------------------------
const RE = /(?:^|[^.\w])(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|require\s*\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']/g;
const RESOLVE_EXTS = ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", "/index.ts", "/index.tsx", "/index.js", "/index.mjs"];
function resolveRel(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec);
  for (const ext of RESOLVE_EXTS) {
    if (existsSync(base + ext) && statSync(base + ext).isFile()) return base;
  }
  return null;
}

const edgeCount = new Map(); // "from\u0000to" -> count
const externalCount = new Map();
const externalizers = new Map(); // unit -> Map(extName -> count)
function addEdge(from, to) {
  const k = from + "\u0000" + to;
  edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
}
const locByUnit = new Map();
for (const u of units) locByUnit.set(u.name, { files: 0, loc: 0 });

for (const u of units) {
  for (const file of filesByUnit.get(u.name)) {
    const text = readFileSync(file, "utf8");
    const lu = locByUnit.get(u.name);
    lu.files += 1;
    lu.loc += text.split("\n").length;
    let m;
    RE.lastIndex = 0;
    while ((m = RE.exec(text))) {
      const spec = m[1] || m[2] || m[3] || m[4];
      if (!spec) continue;
      if (spec.startsWith(".")) {
        const target = resolveRel(file, spec);
        if (!target) continue;
        const tu = unitOf(target);
        if (tu && tu.name !== u.name) addEdge(u.name, tu.name);
      } else if (spec.startsWith("node:")) {
        continue;
      } else if (spec.startsWith("#") || spec.startsWith("@/") ) {
        continue; // subpath imports / tsconfig path alias (stays in-unit)
      } else {
        // bare specifier: internal workspace package or external
        const segs = spec.split("/");
        const name = spec.startsWith("@") ? segs.slice(0, 2).join("/") : segs[0];
        const internal = units.find((x) => x.pkgName === name);
        if (internal && internal.name !== u.name) addEdge(u.name, internal.name);
        else {
          externalCount.set(name, (externalCount.get(name) || 0) + 1);
          if (!externalizers.has(u.name)) externalizers.set(u.name, new Map());
          const em = externalizers.get(u.name);
          em.set(name, (em.get(name) || 0) + 1);
        }
      }
    }
  }
}

// ---- SCCs (Tarjan) --------------------------------------------------------
const adj = new Map();
for (const u of units) adj.set(u.name, []);
for (const k of edgeCount.keys()) {
  const [f, t] = k.split("\u0000");
  adj.get(f).push(t);
}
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
    const scc = [];
    let w;
    do { w = stack.pop(); onStack.delete(w); scc.push(w); } while (w !== v);
    if (scc.length > 1) cycles.push(scc.sort((a, b) => a.localeCompare(b)));
  }
}
for (const u of units) if (!index.has(u.name)) strongconnect(u.name);
cycles.sort((a, b) => a.join(",").localeCompare(b.join(",")));

// ---- entrypoints ----------------------------------------------------------
const units_map = units.map((u) => {
  const { files, loc } = locByUnit.get(u.name);
  const entrypoints = new Set();
  const pkgPath = join(root, u.relRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      for (const cand of [pkg.main, pkg.module, pkg.bin && typeof pkg.bin === "string" ? pkg.bin : null, pkg.bin && typeof pkg.bin === "object" ? Object.values(pkg.bin)[0] : null]) {
        if (!cand) continue;
        const abs = resolve(join(root, u.relRoot), cand);
        if (existsSync(abs)) entrypoints.add(relative(join(root, u.relRoot), abs));
      }
      for (const s of ["dev", "start", "omb", "companion", "serve"]) {
        const m2 = pkg.scripts?.[s]?.match(/(?:node[^ ]*\s+)(\S+\.(?:ts|mjs|js))$/);
        if (m2 && existsSync(join(root, u.relRoot, m2[1]))) entrypoints.add(m2[1]);
      }
    } catch {}
  }
  const rootFiles = filesByUnit.get(u.name).filter((f) => relative(join(root, u.relRoot), f).split(sep).length === 1);
  for (const f of rootFiles) {
    const b = basename(f).replace(/\.[^.]+$/, "");
    if (b === "index" || b === "main" || u.relRoot === "src" && b === "main") {
      entrypoints.add(basename(f));
    }
  }
  if (u.name === "server") entrypoints.add("openmausbot.ts");
  if (u.name === "electron" && existsSync(join(root, "electron", "main.mjs"))) entrypoints.add("main.mjs");
  return {
    entrypoints: [...entrypoints].sort((a, b) => a.localeCompare(b)),
    files, kind: u.kind, loc, name: u.name, path: u.relRoot,
  };
});

const external_top = [...externalCount.entries()]
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  .slice(0, 25)
  .map(([name, count]) => ({ count, name }));

const edges = [...edgeCount.entries()]
  .map(([k, count]) => { const [from, to] = k.split("\u0000"); return { count, from, to }; })
  .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

const result = {
  command: "node architecture-deps.mjs <checkout>",
  cycles,
  edges,
  external_top,
  notes: [
    "Units: the root workspace package ('.') is split into top-level source roots (src, server, electron, companion, shared, enterprise, evals, scripts, cloudflare/composio-broker); other pnpm-workspace packages (apps/docs, cloudflare/control-plane) are units of their own. This yields 11 units, inside the 5-60 range.",
    "Kind 'workspace-package' = directory with its own package.json (incl. pnpm-workspace members); 'source-root' = top-level source tree of the root package.",
    "Edges count import/export-from/dynamic-import/require specifiers that resolve to a file in another unit: relative paths crossing a unit boundary (e.g. server -> ../shared/wire.ts) and internal workspace package names (@openmausbot/companion, @openmausbot/docs, @openmausbot/control-plane).",
    "Skipped when scanning: node_modules, .git, dist, build, dist-companion, third_party (vendored), coverage, public, locales (JSON/i18n data), assets. Test files (*.test.ts, *.node-test.mjs) ARE included in files/loc and edges (vitest imports dominate externals).",
    "src's '@/*' tsconfig alias resolves inside src only, so it never crosses a unit boundary and is not counted as external.",
    "LOC counts lines per file including tests and blank lines; no test exclusion was applied.",
    "SCCs computed with Tarjan's algorithm over the unit-level edge graph.",
    "Deterministic output: units, edges, entrypoints and externals sorted; no timestamps.",
  ],
  repo: REPO,
  sha,
  units: units_map,
};

// sort all object keys recursively for stable output
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]);
    return o;
  }
  return v;
}
process.stdout.write(JSON.stringify(sortKeys(result), null, 2) + "\n");
