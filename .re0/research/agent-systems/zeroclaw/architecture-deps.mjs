#!/usr/bin/env node
// Static dependency-graph scanner for zeroclaw-labs/zeroclaw.
// Reads files as text only; never imports or executes repository code.
// Usage: node architecture-deps.mjs <repo-root>
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const REPO = process.argv[2];
if (!REPO) { console.error('usage: node architecture-deps.mjs <repo-root>'); process.exit(1); }
const SKIP_DIRS = new Set(['target', 'node_modules', 'dist', 'build', '.git', 'vendor', 'third_party', '.cargo']);

function walk(dir, exts, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(join(dir, e.name), exts, out);
    } else if (exts.some(x => e.name.endsWith(x))) out.push(join(dir, e.name));
  }
  return out;
}
const read = p => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

// ---- workspace members from root Cargo.toml
const rootToml = read(join(REPO, 'Cargo.toml')) || '';
const membersMatch = rootToml.match(/members\s*=\s*\[([^\]]*)\]/s);
if (!membersMatch) { console.error('FAIL: no workspace members'); process.exit(1); }
const memberPaths = membersMatch[1].split(',')
  .map(s => s.trim().replace(/^"|"$/g, '').split('#')[0].trim())
  .filter(Boolean);

// Fixture crates living under tests/ directories: skip as units.
const kept = memberPaths.filter(p => !p.split('/').includes('tests'));

// ---- unit metadata from each member's Cargo.toml
const units = [];            // { name, path, kind, rustName, files, loc, entrypoints, deps:Set<internal names>, externals:Map }
const byRustName = new Map(); // rust crate name (underscores) -> unit
const byDepKey = new Map();   // dep key as written (dashes) -> unit

function parseDepSection(toml, section) {
  const re = new RegExp(`^\\[${section}\\]\\s*$`, 'm');
  const m = re.exec(toml);
  if (!m) return [];
  const rest = toml.slice(m.index + m[0].length);
  const end = rest.search(/^\[/m);
  const body = end === -1 ? rest : rest.slice(0, end);
  const keys = [];
  for (const line of body.split('\n')) {
    const k = line.match(/^([A-Za-z0-9_.-]+)\s*=/);
    if (k) keys.push(k[1]);
  }
  return keys;
}

for (const rel of kept) {
  const abs = rel === '.' ? REPO : join(REPO, rel);
  const toml = read(join(abs, 'Cargo.toml'));
  if (!toml) continue;
  const name = (toml.match(/^name\s*=\s*"([^"]+)"/m) || [])[1];
  if (!name) continue;
  const u = {
    name, path: rel, kind: rel === '.' ? 'rust-package' : 'rust-crate',
    rustName: name.replace(/-/g, '_'),
    files: 0, loc: 0, entrypoints: [],
    deps: new Set(), externals: new Map(),
  };
  // entrypoints: [[bin]] targets + src/main.rs + src/lib.rs
  for (const bm of toml.matchAll(/\[\[bin\]\][\s\S]*?path\s*=\s*"([^"]+)"/g)) {
    if (existsSync(join(abs, bm[1]))) u.entrypoints.push(bm[1]);
  }
  if (!u.entrypoints.length) {
    for (const ep of ['src/main.rs', 'src/lib.rs']) {
      if (existsSync(join(abs, ep))) u.entrypoints.push(ep);
    }
  } else if (existsSync(join(abs, 'src/main.rs'))) u.entrypoints.push('src/main.rs');
  // dependency sections (build/normal only for externals; all three for internal edges)
  for (const sec of ['dependencies', 'dev-dependencies', 'build-dependencies']) {
    for (const key of parseDepSection(toml, sec)) {
      if (key === 'workspace' || key === 'features' || key === 'version' || key === 'path' || key === 'optional') continue;
      u.deps.add(key);
      if (sec === 'dependencies') u.externals.set(key, (u.externals.get(key) || 0) + 1);
    }
  }
  // source files
  const rsFiles = walk(abs, ['.rs']);
  u.files = rsFiles.length;
  u.loc = rsFiles.reduce((n, f) => n + read(f).split('\n').length, 0);
  u.rsFiles = rsFiles;
  units.push(u);
  byDepKey.set(name, u);
  byRustName.set(u.rustName, u);
}

// ---- JS/TS unit: web/ (standalone npm package, not a Rust member)
const webPkgPath = join(REPO, 'web', 'package.json');
const webPkg = read(webPkgPath);
if (webPkg) {
  const pkg = JSON.parse(webPkg);
  const abs = join(REPO, 'web');
  const exts = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
  const files = walk(abs, exts);
  const u = {
    name: pkg.name || 'zeroclaw-web', path: 'web', kind: 'js-package',
    rustName: null, files: files.length,
    loc: files.reduce((n, f) => n + read(f).split('\n').length, 0),
    entrypoints: ['index.html'],
    deps: new Set(), externals: new Map(), rsFiles: [],
  };
  for (const [k] of Object.entries(pkg.dependencies || {})) u.externals.set(k, (u.externals.get(k) || 0) + 1);
  units.push(u);
}

// Strip //, ///, //! line comments and /* */ block comments (and string literals
// so comment markers inside strings do not confuse the stripper).
function stripComments(src) {
  let out = '', i = 0;
  while (i < src.length) {
    const c = src[i];
    // raw / byte strings: r"...", r#"..."#, br"...", b"..."
    const prev = i > 0 ? src[i-1] : '';
    if (/[br]/.test(c) && !/[A-Za-z0-9_]/.test(prev)) {
      let j = i; let bs = false;
      if (src[j] === 'b') { bs = true; j++; }
      if (src[j] === 'r') {
        j++;
        let hashes = 0;
        while (src[j] === '#') { hashes++; j++; }
        if (src[j] === '"') {
          const closer = '"' + '#'.repeat(hashes);
          i = src.indexOf(closer, j + 1);
          i = i === -1 ? src.length : i + closer.length;
          continue;
        }
      }
      if (bs && src[j] === '"') {
        // plain byte string: fall through to normal quote handling from j
        i = j;
      }
    }
    const cc = src[i];
    if (cc === '"') {
      out += cc; i++;
      while (i < src.length) {
        if (src[i] === '\\') { out += src[i] + (src[i+1] || ''); i += 2; continue; }
        out += src[i];
        if (src[i] === '"') { i++; break; }
        i++;
      }
    } else if (cc === "'" && /^'(?:\\u\{[0-9a-fA-F_]+\}|\\.|[^'\\])'/.test(src.slice(i, i + 12))) {
      // char literal only; lifetimes like 'static are not strings
      const m = src.slice(i).match(/^'(?:\\u\{[0-9a-fA-F_]+\}|\\.|[^'\\])'/);
      out += m[0]; i += m[0].length;
    } else if (cc === '/' && src[i+1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (cc === '/' && src[i+1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i+1] === '/')) i++;
      i += 2;
    } else { out += cc; i++; }
  }
  return out;
}

// ---- internal edges from `use`/path references in Rust sources
const edges = new Map(); // "from\u0000to" -> count
for (const u of units) {
  for (const f of u.rsFiles) {
    const text = stripComments(read(f));
    for (const v of units) {
      if (v === u || !v.rustName) continue;
      const re = new RegExp(`(?:^|[^A-Za-z0-9_])${v.rustName}::`, 'g');
      const n = (text.match(re) || []).length;
      if (n > 0) {
        const k = u.name + '\u0000' + v.name;
        edges.set(k, (edges.get(k) || 0) + n);
      }
    }
  }
}
const edgeList = [...edges.entries()].map(([k, count]) => {
  const [from, to] = k.split('\u0000');
  return { from, to, count };
}).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

// ---- SCCs (Tarjan) for cycles
const idx = new Map(), low = new Map(), on = new Set(), stack = [], sccs = [];
let counter = 0;
const adj = new Map(units.map(u => [u.name, []]));
for (const e of edgeList) adj.get(e.from)?.push(e.to);
function strongconnect(v) {
  idx.set(v, counter); low.set(v, counter); counter++;
  stack.push(v); on.add(v);
  for (const w of adj.get(v) || []) {
    if (!idx.has(w)) { strongconnect(w); low.set(v, Math.min(low.get(v), low.get(w))); }
    else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
  }
  if (low.get(v) === idx.get(v)) {
    const c = [];
    let w;
    do { w = stack.pop(); on.delete(w); c.push(w); } while (w !== v);
    if (c.length > 1) sccs.push(c.sort());
  }
}
for (const u of units) if (!idx.has(u.name)) strongconnect(u.name);
sccs.sort((a, b) => a[0].localeCompare(b[0]));

// ---- external top 25
const extTotal = new Map();
for (const u of units) for (const [k, n] of u.externals) extTotal.set(k, (extTotal.get(k) || 0) + n);
const external_top = [...extTotal.entries()]
  .map(([name, count]) => ({ name, count }))
  .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  .slice(0, 25);

// ---- assemble, keys sorted
const out = {
  repo: 'zeroclaw-labs/zeroclaw',
  sha: '30fabebc7056dd38a946aaa7c47696d10253416d',
  command: `node ${import.meta.url.replace('file://', '')} ${REPO}`,
  units: units
    .map(u => ({
      name: u.name, path: u.path, kind: u.kind, files: u.files, loc: u.loc,
      entrypoints: u.entrypoints.sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name)),
  edges: edgeList,
  cycles: sccs,
  external_top,
  notes: [
    'Units are the Cargo workspace members from the root Cargo.toml [workspace] members list (root package zeroclaw at "." plus crates/* and apps/*), plus the standalone npm package web/ as a JS/TS unit.',
    'Test-fixture crates under crates/*/tests/fixtures are workspace members but are excluded as units.',
    'File/loc counts include each unit test files (tests/ dirs and #[cfg(test)] code are NOT excluded).',
    'Edges count Rust `use`/path references of the form <crate_name>:: in .rs source after stripping comments and string literals, resolved to the unit whose crate name matches; dev-only crate names referenced only in Cargo.toml do not create edges.',
    'Skipped during scan: target/, node_modules/, dist/, build/, .git/, vendor/, third_party/ directories; web/dist build output; generated web API types are not separately detected.',
    'external_top counts keys in [dependencies] sections of all unit Cargo.tomls plus the web/ package.json dependencies.',
  ],
};
const sorted = JSON.stringify(out, (key, value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  }
  return value;
}, 2);
process.stdout.write(sorted + '\n');
