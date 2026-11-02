#!/usr/bin/env node
// Deterministic static dependency scan for openclaw/openclaw.
// Reads files as text only; never imports or executes repository code.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname, relative, sep } from 'node:path';

const REPO = process.argv[2];
if (!REPO) { console.error('usage: node architecture-deps.mjs <repo-dir>'); process.exit(1); }
const ROOT = resolve(REPO);

const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'build', 'out', 'vendor',
  'third_party', '.git', '.artifacts', '.turbo', 'coverage', '.next', 'Pods', 'DerivedData']);
const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.rs']);
const IS_TEST = (p) => /(\.test\.|\.spec\.|\.live\.|\/test\/|\/tests\/|\/__tests__\/)/.test(p.replaceAll('\\', '/'));
const IS_GENERATED = (p) => /(\.generated\.|\/\.generated\/|\.snap$)/.test(p.replaceAll('\\', '/'));

function walk(dir, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || e.name === '.generated') continue;
      walk(p, out);
    } else if (e.isFile()) {
      out.push(p);
    }
  }
}
const allFiles = [];
walk(ROOT, allFiles);

// ---- Unit definitions (granularity: workspace directories, not 140 extension packages) ----
const units = [
  { name: 'root', kind: 'package', bases: [''] },               // workspace "." : root files, src/, scripts/, test/, qa/
  { name: 'ui', kind: 'package', bases: ['ui'] },
  { name: 'crates/openclaw-gateway-client', kind: 'crate', bases: ['crates/openclaw-gateway-client'] },
  { name: 'crates/openclaw-node-host', kind: 'crate', bases: ['crates/openclaw-node-host'] },
];
for (const d of readdirSync(join(ROOT, 'packages')).sort()) {
  if (existsSync(join(ROOT, 'packages', d, 'package.json'))) {
    units.push({ name: `packages/${d}`, kind: 'package', bases: [`packages/${d}`] });
  }
}
units.push({ name: 'extensions', kind: 'workspace-group', bases: ['extensions'] });
// map repo-relative dir -> unit (longest prefix wins)
const UNIT_BY_DIR = [];
for (const u of units) for (const b of u.bases) UNIT_BY_DIR.push([b === '' ? '' : b + '/', u]);
UNIT_BY_DIR.sort((a, b) => b[0].length - a[0].length);
function unitOf(relFile) {
  for (const [pfx, u] of UNIT_BY_DIR) if (pfx === '' ? !/^(crates|packages|extensions|ui)\//.test(relFile) : relFile.startsWith(pfx)) return u;
  return null;
}

// internal package-name map from package.json / Cargo.toml
const nameToUnit = new Map();
for (const u of units) {
  const pj = join(ROOT, u.bases[0] || '.', 'package.json');
  if (u.kind !== 'crate' && existsSync(pj)) {
    try { nameToUnit.set(JSON.parse(readFileSync(pj, 'utf8')).name, u); } catch {}
  }
  const ct = join(ROOT, u.bases[0], 'Cargo.toml');
  if (u.kind === 'crate' && existsSync(ct)) {
    const m = readFileSync(ct, 'utf8').match(/^name\s*=\s*"([^"]+)"/m);
    if (m) nameToUnit.set(m[1], u);
  }
}

const countByFile = new Map();
const filesByUnit = new Map(units.map((u) => [u, []]));
const locByUnit = new Map(units.map((u) => [u, 0]));
const edgeCount = new Map(); // "a\u0000b" -> n
const extCount = new Map();

for (const f of allFiles) {
  const ext = f.slice(f.lastIndexOf('.'));
  if (!CODE_EXT.has(ext)) continue;
  const rel = relative(ROOT, f).split(sep).join('/');
  if (IS_GENERATED(rel)) continue;
  const u = unitOf(rel);
  if (!u) continue;
  const isRust = ext === '.rs';
  let text;
  try { text = readFileSync(f, 'utf8'); } catch { continue; }
  countByFile.set(rel, text);
  filesByUnit.get(u).push(rel);
  locByUnit.set(u, locByUnit.get(u) + text.split('\n').length);

  const specifiers = [];
  if (isRust) {
    for (const m of text.matchAll(/^\s*use\s+([A-Za-z_][\w]*)\s*::/gm)) specifiers.push(m[1]);
    for (const m of text.matchAll(/([A-Za-z_][\w]*)::(?:[A-Za-z_][\w]*\s*::)*/g)) specifiers.push(m[1]);
  } else {
    for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*|require\s*\(\s*|import\.meta\.resolve\s*\(\s*)(['"])([^'"\n]+)\1/g)) specifiers.push(m[2]);
  }
  for (const spec of specifiers) {
    let target = null;
    if (spec.startsWith('.') || spec.startsWith('#')) {
      const base = resolve(dirname(f), spec);
      const cands = [base, base + '.ts', base + '.tsx', base + '.js', base + '.mjs', base + '.rs',
        join(base, 'index.ts'), join(base, 'index.tsx'), join(base, 'index.js'), join(base, 'index.mjs'),
        join(base, 'src', 'index.ts'), base + '.d.ts', base + '.d.mts'];
      let hit = null;
      for (const c of cands) {
        const rc = relative(ROOT, c).split(sep).join('/');
        if (countByFile.has(rc) || (existsSync(c) && statSync(c).isFile())) { hit = rc; break; }
      }
      if (hit) target = unitOf(hit);
    } else {
      // bare specifier: check scoped prefix (@openclaw/foo) then full name, then first two segments
      const segs = spec.split('/');
      const cands = segs[0].startsWith('@') ? [segs.slice(0, 2).join('/')] : [segs[0]];
      for (const c of cands) { const t = nameToUnit.get(c); if (t) { target = t; break; } }
    }
    if (target && target !== u) {
      const k = u.name + '\u0000' + target.name;
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    } else if (!target && !spec.startsWith('.') && !spec.startsWith('#') && !spec.startsWith('node:')) {
      if (isRust && /^(crate|self|super|core|std|alloc)$/.test(spec)) continue;
      extCount.set(spec, (extCount.get(spec) || 0) + 1);
    }
  }
}

// entrypoints: package.json bin/main/exports targets + src/entry.ts / index files present on disk
const entryByUnit = new Map(units.map((u) => [u, []]));
for (const u of units) {
  const base = join(ROOT, u.bases[0] || '.');
  const set = new Set();
  if (u.kind === 'package') {
    const pj = join(base, 'package.json');
    if (existsSync(pj)) {
      try {
        const p = JSON.parse(readFileSync(pj, 'utf8'));
        const add = (v) => { if (typeof v === 'string') { const rc = relative(ROOT, resolve(base, v)).split(sep).join('/'); if (countByFile.has(rc)) set.add(rc); } };
        add(p.main); add(p.module); add(p.bin);
        if (p.exports) (function walkExp(x) { if (typeof x === 'string') add(x); else if (x && typeof x === 'object') for (const v of Object.values(x)) walkExp(v); })(p.exports);
      } catch {}
    }
  } else if (u.kind === 'crate') {
    const rc = u.bases[0] + '/src/lib.rs';
    if (countByFile.has(rc)) set.add(rc);
    const mc = u.bases[0] + '/src/main.rs';
    if (countByFile.has(mc)) set.add(mc);
  }
  for (const cand of [u.bases[0] ? `${u.bases[0]}/src/entry.ts` : 'src/entry.ts', u.bases[0] ? `${u.bases[0]}/index.ts` : '']) {
    if (cand && countByFile.has(cand)) set.add(cand);
  }
  entryByUnit.set(u, [...set].sort());
}

// SCC (Tarjan) on unit graph
const adj = new Map(units.map((u) => [u.name, []]));
for (const k of edgeCount.keys()) { const [a, b] = k.split('\u0000'); adj.get(a).push(b); }
const index = new Map(), low = new Map(), onStack = new Set(), stack = [], sccs = [];
let idx = 0;
const strongconnect = function (v) {
  index.set(v, idx); low.set(v, idx); idx++; stack.push(v); onStack.add(v);
  for (const w of adj.get(v)) {
    if (!index.has(w)) { strongconnect(w); low.set(v, Math.min(low.get(v), low.get(w))); }
    else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
  }
  if (low.get(v) === index.get(v)) {
    const c = [];
    for (;;) { const w = stack.pop(); onStack.delete(w); c.push(w); if (w === v) break; }
    if (c.length > 1) sccs.push(c);
  }
};
strongconnect(units[0].name);
for (const u of units) if (!index.has(u.name)) strongconnect(u.name);

const keySort = (a, b) => a.name.localeCompare(b.name);
const out = {
  repo: 'openclaw/openclaw',
  sha: 'aee313609a4d3d01185905f60089daa744fec7c2',
  command: 'node ' + resolve(import.meta.url.replaceAll('%20', ' ').replace('file://', '')) + ' ' + REPO,
  units: units.sort(keySort).map((u) => ({
    name: u.name, path: u.bases[0] || '.', kind: u.kind,
    files: filesByUnit.get(u).length, loc: locByUnit.get(u), entrypoints: entryByUnit.get(u),
  })),
  edges: [...edgeCount.entries()].map(([k, count]) => { const [from, to] = k.split('\u0000'); return { from, to, count }; })
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
  cycles: sccs.map((c) => c.sort()).sort((a, b) => a.join(',').localeCompare(b.join(','))),
  external_top: [...extCount.entries()].map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 25),
  notes: [
    'Unit granularity: pnpm-workspace directories instead of all ~140 extensions/* packages, which would exceed the 60-unit cap. Units: root workspace (.), ui, each packages/* workspace (24), extensions/* grouped as one unit, and both crates/* Rust crates.',
    'extensions/* internal cross-package edges are counted only when a bare @openclaw/* package-name import resolves to a packages/* unit; extension-to-extension imports collapse inside the grouped unit.',
    'apps/* (Swift/Kotlin/Xcode native apps), docs, skills, examples and config dirs are skipped: not workspace units and not JS/TS/Rust source roots.',
    'Skipped trees: node_modules, target, dist, build, out, vendor, third_party, .git, .artifacts, coverage, Pods, and files matching *.generated.* or under .generated/.',
    'files/loc count .ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts/.rs text files; tests (.test./.spec./.live./test dirs) are INCLUDED, so counts include test code.',
    'Edges: static import/export-from/dynamic import/require/import.meta.resolve specifiers for JS/TS; use and path statements for Rust. Relative specifiers resolved by file-existence probing; bare specifiers matched against workspace package.json names and Cargo.toml crate names.',
    'Entry points: package.json bin/main/exports targets and src/entry.ts found on disk for packages; lib.rs/main.rs for crates.',
  ],
};
// deterministic command line
out.command = `node /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/openclaw/architecture-deps.mjs ${REPO}`;
const sorted = Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
console.log(JSON.stringify(sorted, null, 2));
