import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// A stale path is a document or a comment that still names something removed as if it were current: the flat home
// layout the role split replaced (S1-S3), and the decision records (S4). The repo
// learned this the hard way: the role-split change edited about forty files, and the leftovers in skill docs and harness
// scripts were found by hand weeks later (`.scratch/layout`, the verify skills). The check is a gate on the present, not a
// migration tool: the files that are *about* the old layout are listed below with the reason they are allowed.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface StaleRule {
  readonly name: string;
  readonly pattern: RegExp;
  readonly reason: string;
}

export const RULES: readonly StaleRule[] = [
  {
    name: "S1",
    // operator.sock never existed under bot/state: the host opened no socket since issue 11, so the name is stale
    // at any depth under bot/, not only the flat pre-split path the other three names are.
    pattern: /\bbot\/(?:pivot\.sqlite|telemetry\.sqlite|logs)\b|\bbot\/(?:state\/)?operator\.sock\b/,
    reason: "machine-written state lives in bot/state since the role split; operator.sock does not exist at any path",
  },
  {
    name: "S2",
    pattern: /\bagent\/work\b/,
    reason: "a Ticket's cwd is agent/tickets; agent/work only holds Tickets created before the migration",
  },
  {
    name: "S3",
    pattern: /\b(?:SOUL|MAIN|EXECUTOR)\.md\b/,
    reason: "one AGENTS.md per role replaced the three layer files",
  },
  {
    name: "S4",
    pattern: /\bADR[- ]?\d{4}\b|\bdocs\/adr\b/,
    reason:
      "decision records are gone: a rule is a check, a test or a line of AGENTS.md, and its reason is in git log (`git show adr-archive:docs/adr` for the old records)",
  },
];

// A file under docs/adr/ is an offender by its path alone, so a decision record cannot come back unnoticed.
const RECORD_DIR = "docs/adr/";
// ALLOWED is about the old layout (S1-S3). S4 has its own, shorter list: only the rule's own fixtures may cite a decision record.
const S4_ALLOWED = ["scripts/check-stale-paths.test.ts"];

// Paths that name the old layout on purpose, each with the reason. A prefix is a directory (ending with a separator) or a file (matched from its start).
// This script itself is exempt: its rules and reasons spell the tokens out.
export const ALLOWED: readonly { readonly prefix: string; readonly reason: string }[] = [
  { prefix: "docs/environments.md", reason: "one sentence says there are no such files" },
  { prefix: "packages/host/src/home-layout.ts", reason: "the guard that names the old files" },
  { prefix: "packages/host/src/migrate.ts", reason: "the migration that moves them" },
  { prefix: "packages/host/test/", reason: "tests build both the old and the new layout" },
  { prefix: "packages/core/test/", reason: "fixtures still quote the old prompt files" },
  { prefix: ".agents/skills/verify-pivot/fixtures/", reason: "the headings the migration writes into AGENTS.md" },
  { prefix: ".agents/skills/verify-pivot/features/new-ticket.md", reason: "the legacy note on a Ticket's cwd" },
  { prefix: ".agents/skills/verify-pivot/features/prompts.md", reason: "the note that the fixture headings come from the migration" },
  { prefix: ".agents/skills/verify-pivot/SKILL.md", reason: "the legacy work directory stop.sh copies if present" },
  { prefix: ".agents/skills/verify-pivot/scripts/stop.sh", reason: "it copies a legacy agent/work if a run has one" },
  { prefix: ".agents/skills/verify-environments/features/pivot-home.md", reason: "describes the old-layout guard" },
  { prefix: ".agents/skills/verify-environments/scripts/check-isolation.sh", reason: "builds an old home to assert the guard" },
  { prefix: "scripts/check-stale-paths.test.ts", reason: "the fixtures the rules are tested on" },
];

const TEXT_FILE = /\.(?:md|ts|sh|json)$/;
// Historical reasoning, harness state, the private untracked .scratch/ and dependencies: not this repo's documents.
// The bench branch keeps its research notes under .re0/ (main moved that tree to the re0-archive tag).
const SKIP_DIRS = new Set(["node_modules", ".git", ".re0", ".pi", ".omo", ".senpi", ".scratch"]);

export interface Offender {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly reason: string;
  readonly text: string;
}

export interface StaleResult {
  readonly offenders: readonly Offender[];
  readonly scanned: number;
}

const allowed = (path: string): boolean => path === "scripts/check-stale-paths.ts" || ALLOWED.some((entry) => path.startsWith(entry.prefix));

// Pure enough to test: takes a list of {path, text} rather than walking the disk.
export function scan(files: readonly { readonly path: string; readonly text: string }[]): StaleResult {
  const offenders: Offender[] = [];
  for (const file of files) {
    if (file.path.startsWith(RECORD_DIR)) {
      offenders.push({ file: file.path, line: 1, rule: "S4", reason: RULES[3]!.reason, text: "a decision record" });
      continue;
    }
    const layoutAllowed = allowed(file.path);
    const recordsAllowed = file.path === "scripts/check-stale-paths.ts" || S4_ALLOWED.some((prefix) => file.path.startsWith(prefix));
    if (layoutAllowed && recordsAllowed) continue;
    const lines = file.text.split("\n");
    for (const [index, line] of lines.entries()) {
      for (const rule of RULES) {
        if (rule.name === "S4" ? recordsAllowed : layoutAllowed) continue;
        if (!rule.pattern.test(line)) continue;
        offenders.push({ file: file.path, line: index + 1, rule: rule.name, reason: rule.reason, text: line.trim().slice(0, 160) });
        break;
      }
    }
  }
  return { offenders, scanned: files.length };
}

export async function checkTree(root: string = repoRoot): Promise<StaleResult> {
  const files: { path: string; text: string }[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(path);
        continue;
      }
      const rel = relative(root, path).split(sep).join("/");
      if (!TEXT_FILE.test(entry.name)) continue;
      files.push({ path: rel, text: await readFile(path, "utf8") });
    }
  }
  await walk(root);
  return scan(files);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await checkTree();
  for (const offender of result.offenders) console.log(`${offender.file}:${offender.line}: ${offender.rule} ${offender.reason}\n    ${offender.text}`);
  console.log(`stale paths ${result.offenders.length === 0 ? "ok" : `FAILED (${result.offenders.length})`}: ${result.scanned} files scanned`);
  process.exitCode = result.offenders.length === 0 ? 0 : 1;
}
