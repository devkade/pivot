import { readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ALLOWED_BARE: RegExp[] = [/^@pivot\/plugin-sdk(\/|$)/, /^@earendil-works\//, /^node:/];

// agent-messenger is pinned by the Discord messenger plugin alone (contract S1a section 7, point 2).
const MESSENGER_ONLY: RegExp[] = [/^agent-messenger(\/|$)/];
const messengerDir = join(repoRoot, "plugins", "messenger");

const SPEC_RE = /\b(?:from|import|require)\s*\(?\s*["']([^"'\n]+)["']/g;

type Offender = { file: string; line: number; spec: string; reason: string };

async function listTsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listTsFiles(full)));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

async function scannedPackageDirs(): Promise<string[]> {
  const dirs: string[] = [];
  for (const entry of await readdir(join(repoRoot, "plugins"), { withFileTypes: true })) {
    if (entry.isDirectory()) dirs.push(join(repoRoot, "plugins", entry.name));
  }
  dirs.push(join(repoRoot, "packages", "plugin-sdk"));
  return dirs;
}

function violation(file: string, pkgDir: string, spec: string): string | undefined {
  if (spec === "@pivot/core" || spec.startsWith("@pivot/core/")) return "imports @pivot/core";
  if (spec.startsWith(".") || spec.startsWith("/")) {
    const rel = relative(pkgDir, resolve(dirname(file), spec));
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
      return "relative path leaves its package";
    }
    return undefined;
  }
  if (ALLOWED_BARE.some((re) => re.test(spec))) return undefined;
  if (pkgDir === messengerDir && MESSENGER_ONLY.some((re) => re.test(spec))) return undefined;
  return "bare package outside allowlist";
}

const offenders: Offender[] = [];
let scanned = 0;
for (const pkgDir of await scannedPackageDirs()) {
  for (const file of await listTsFiles(pkgDir)) {
    scanned++;
    const src = await readFile(file, "utf8");
    for (const m of src.matchAll(SPEC_RE)) {
      const spec = m[1] ?? "";
      const reason = violation(file, pkgDir, spec);
      if (reason) {
        const line = src.slice(0, m.index ?? 0).split("\n").length;
        offenders.push({ file: relative(repoRoot, file), line, spec, reason });
      }
    }
  }
}

if (offenders.length > 0) {
  for (const o of offenders) console.error(`${o.file}:${o.line}: ${o.reason}: "${o.spec}"`);
  console.error(`check:deps failed: ${offenders.length} offending import(s) in ${scanned} scanned files`);
  process.exitCode = 1;
} else {
  console.log(`check:deps ok: ${scanned} files scanned`);
}
