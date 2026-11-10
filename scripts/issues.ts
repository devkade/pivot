import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The issue tracker is local markdown (.scratch/<feature>/issues/NN-<slug>.md, docs/agents/issue-tracker.md). Its
// conventions were prose only, so answering "what is open, what blocks it, what can be started" meant hand-written grep
// loops every time, and a blocker pointing at a wontfix issue went unnoticed (skills/03 named skills/01). This turns those
// conventions into a command: one line per issue, the frontier the tracker defines, and a non-zero exit for a blocker that
// can never clear.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export type Mode = "status" | "blockers" | "frontier";

export interface Blocker {
  // The reference as written: "layout/02", or "<own feature>/02" for a bare number.
  readonly ref: string;
  readonly found: boolean;
  readonly status?: string;
}

export interface Issue {
  readonly id: string;
  readonly feature: string;
  readonly number: number;
  readonly file: string;
  readonly title: string;
  readonly status: string;
  readonly type?: string;
  // `Deferred:` records a decision that the issue must not start yet (skills/03). It is prose by convention, so the
  // frontier reads it: a deferred issue is open but not startable.
  readonly deferred?: string;
  readonly blockedBy: readonly Blocker[];
}

interface RawIssue extends Omit<Issue, "blockedBy"> {
  readonly blockedBy?: readonly string[];
}

const TERMINAL = new Set(["resolved", "wontfix"]);
export const isOpen = (issue: Issue): boolean => !TERMINAL.has(issue.status);
// A wontfix or a missing issue can never clear, so an issue that names one is stuck by definition.
export const isDangling = (blocker: Blocker): boolean => !blocker.found || blocker.status === "wontfix";
export const isUnblocked = (issue: Issue): boolean => issue.blockedBy.every((blocker) => blocker.found && blocker.status === "resolved");
export const frontier = (issues: readonly Issue[]): Issue[] => issues.filter((issue) => isOpen(issue) && isUnblocked(issue) && issue.deferred === undefined);
// Only an open issue's blockers are actionable: a closed issue keeps its blocker line as history (skills/02 was resolved
// while its loader issue became wontfix).
export const dangling = (issues: readonly Issue[]): { readonly issue: Issue; readonly blocker: Blocker }[] =>
  issues.filter(isOpen).flatMap((issue) => issue.blockedBy.filter(isDangling).map((blocker) => ({ issue, blocker })));

const field = (text: string, name: string): string | undefined => new RegExp(`^${name}:\\s*(.+)$`, "m").exec(text)?.[1]?.trim();

// Blocker references: "layout/02", "<feature>/12", or a bare number that means the same feature. Everything else on the
// line ("(paths)", "unless done together", "none") is prose and ignored.
export function blockersOf(line: string | undefined, feature: string): string[] {
  if (line === undefined) return [];
  const refs = new Set<string>();
  for (const match of line.matchAll(/\b([a-z][a-z-]*)\/(\d{1,3})\b/g)) refs.add(`${match[1]}/${match[2]!.padStart(2, "0")}`);
  const withoutRefs = line.replace(/\b[a-z][a-z-]*\/\d{1,3}\b/g, " ");
  for (const match of withoutRefs.matchAll(/(?:^|[\s,(])(\d{1,3})(?=[\s,)]|$)/g)) refs.add(`${feature}/${match[1]!.padStart(2, "0")}`);
  return [...refs];
}

async function rawIssues(root: string): Promise<RawIssue[]> {
  const scratch = join(root, ".scratch");
  let features: string[];
  try {
    features = (await readdir(scratch, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
  const issues: RawIssue[] = [];
  for (const feature of features.sort()) {
    let files: string[];
    try {
      files = (await readdir(join(scratch, feature, "issues"))).filter((name) => /^\d{2}-.*\.md$/.test(name)).sort();
    } catch {
      continue; // a feature directory without issues is a spec only
    }
    for (const name of files) {
      const file = [".scratch", feature, "issues", name].join("/");
      const text = await readFile(join(root, file), "utf8");
      const type = field(text, "Type");
      const deferred = field(text, "Deferred");
      issues.push({
        id: `${feature}/${name.slice(0, 2)}`,
        feature,
        number: Number(name.slice(0, 2)),
        file,
        title: /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? name,
        status: field(text, "Status") ?? "none",
        ...(type === undefined ? {} : { type }),
        ...(deferred === undefined ? {} : { deferred }),
        blockedBy: blockersOf(field(text, "Blocked by"), feature),
      });
    }
  }
  return issues;
}

export function resolveBlockers(raw: readonly RawIssue[]): Issue[] {
  const byId = new Map(raw.map((issue) => [issue.id, issue]));
  return raw.map((issue) => ({
    ...issue,
    blockedBy: (issue.blockedBy ?? []).map((ref) => {
      const target = byId.get(ref);
      return target === undefined ? { ref, found: false } : { ref, found: true, status: target.status };
    }),
  }));
}

export async function loadIssues(root: string = repoRoot): Promise<Issue[]> {
  return resolveBlockers(await rawIssues(root));
}

function line(issue: Issue): string {
  const deferred = issue.deferred === undefined ? "" : `  deferred: ${issue.deferred.split(".")[0]}`;
  const blockers = issue.blockedBy.length === 0 ? "" : `  blocked by ${issue.blockedBy.map((b) => `${b.ref} (${b.found ? b.status : "missing"})`).join(", ")}`;
  return `${issue.id.padEnd(18)} ${issue.status.padEnd(13)} ${issue.title}${deferred}${blockers}`;
}

// Every mode reports the dangling blockers first: they are an error in the tracker, not a filter.
export function report(issues: readonly Issue[], mode: Mode): string[] {
  const lines: string[] = [];
  const bad = dangling(issues);
  for (const { issue, blocker } of bad) {
    lines.push(`dangling blocker: ${issue.id} names ${blocker.ref}, which is ${blocker.found ? blocker.status : "missing"}; it can never clear`);
  }
  const open = issues.filter(isOpen);
  if (mode === "status") {
    for (const issue of issues) lines.push(line(issue));
    lines.push(`${issues.length} issues: ${open.length} open, ${issues.length - open.length} closed, ${frontier(issues).length} unblocked and open`);
  } else if (mode === "blockers") {
    const withBlockers = issues.filter((issue) => issue.blockedBy.length > 0);
    for (const issue of withBlockers) lines.push(line(issue));
    lines.push(`${withBlockers.length} of ${issues.length} issues name a blocker`);
  } else {
    const ready = frontier(issues);
    for (const issue of ready) lines.push(line(issue));
    const blocked = open.filter((issue) => !isUnblocked(issue));
    lines.push(`${ready.length} can start now; ${blocked.length} open but blocked, ${open.filter((issue) => issue.deferred !== undefined).length} deferred${bad.length === 0 ? "" : `, ${bad.length} dangling`}`);
  }
  return lines;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  if (arg !== undefined && arg !== "--status" && arg !== "--blockers" && arg !== "--frontier") {
    console.error("usage: issues.ts [--status | --blockers | --frontier]");
    process.exitCode = 2;
  } else {
    const issues = await loadIssues();
    const mode: Mode = arg === "--blockers" ? "blockers" : arg === "--frontier" ? "frontier" : "status";
    for (const text of report(issues, mode)) console.log(text);
    process.exitCode = dangling(issues).length === 0 ? 0 : 1;
  }
}
