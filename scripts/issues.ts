import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// The issue tracker is GitHub Issues (docs/agents/issue-tracker.md): the triage role is a label, a blocker is a
// `Blocked by: #N` line and a deferral a `Deferred:` line in the body. Those conventions are prose only, so answering
// "what is open, what blocks it, what can be started" meant hand-written queries every time, and a blocker pointing at a
// wontfix issue went unnoticed (skills/03 named skills/01 in the local tracker this replaced). This turns those
// conventions into a command: one line per issue, the frontier the tracker defines, and a non-zero exit for a blocker
// that can never clear.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export type Mode = "status" | "blockers" | "frontier";

// The fields `gh issue list --json` returns for one issue.
export interface GitHubIssue {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly stateReason?: string;
  readonly labels: readonly { readonly name: string }[];
  readonly body: string;
}

export interface Blocker {
  readonly ref: string;
  readonly found: boolean;
  readonly status?: string;
}

export interface Issue {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status: string;
  // `Deferred:` records a decision that the issue must not start yet. It is prose by convention, so the frontier reads
  // it: a deferred issue is open but not startable.
  readonly deferred?: string;
  readonly blockedBy: readonly Blocker[];
}

const TRIAGE = ["needs-triage", "needs-info", "ready-for-agent", "ready-for-human"];
const TERMINAL = new Set(["resolved", "wontfix"]);
export const isOpen = (issue: Issue): boolean => !TERMINAL.has(issue.status);
// A wontfix or a missing issue can never clear, so an issue that names one is stuck by definition.
export const isDangling = (blocker: Blocker): boolean => !blocker.found || blocker.status === "wontfix";
export const isUnblocked = (issue: Issue): boolean => issue.blockedBy.every((blocker) => blocker.found && blocker.status === "resolved");
export const frontier = (issues: readonly Issue[]): Issue[] => issues.filter((issue) => isOpen(issue) && isUnblocked(issue) && issue.deferred === undefined);
// Only an open issue's blockers are actionable: a closed issue keeps its blocker line as history.
export const dangling = (issues: readonly Issue[]): { readonly issue: Issue; readonly blocker: Blocker }[] =>
  issues.filter(isOpen).flatMap((issue) => issue.blockedBy.filter(isDangling).map((blocker) => ({ issue, blocker })));

const field = (text: string, name: string): string | undefined => new RegExp(`^${name}:\\s*(.+)$`, "m").exec(text)?.[1]?.trim();

// Every `#N` on the line is a blocker. Everything else ("(paths)", "unless done together", a pre-migration
// `layout/02 (resolved ...)`) is prose and ignored.
export function blockersOf(line: string | undefined): string[] {
  if (line === undefined) return [];
  return [...new Set([...line.matchAll(/(?:^|[^\w#])#(\d+)\b/g)].map((match) => `#${match[1]}`))];
}

// The wontfix label is terminal in either state: the documented procedure labels first and closes second, so an open
// issue carrying it is between those steps (or its close failed) and must not reach the frontier. Closed as not planned
// is wontfix too; any other close is resolved. An open issue's status is otherwise its triage label.
export function statusOf(issue: GitHubIssue): string {
  const labels = issue.labels.map((label) => label.name);
  if (labels.includes("wontfix")) return "wontfix";
  if (issue.state === "CLOSED") return issue.stateReason === "NOT_PLANNED" ? "wontfix" : "resolved";
  return TRIAGE.find((role) => labels.includes(role)) ?? "none";
}

export function fromGitHub(raw: readonly GitHubIssue[]): Issue[] {
  const parsed = [...raw]
    .sort((a, b) => a.number - b.number)
    .map((issue) => {
      const body = issue.body.replace(/\r\n/g, "\n");
      const deferred = field(body, "Deferred");
      return {
        id: `#${issue.number}`,
        number: issue.number,
        title: issue.title,
        status: statusOf(issue),
        ...(deferred === undefined ? {} : { deferred }),
        refs: blockersOf(field(body, "Blocked by")),
      };
    });
  const byId = new Map(parsed.map((issue) => [issue.id, issue]));
  return parsed.map(({ refs, ...issue }) => ({
    ...issue,
    blockedBy: refs.map((ref) => {
      const target = byId.get(ref);
      return target === undefined ? { ref, found: false } : { ref, found: true, status: target.status };
    }),
  }));
}

const LIMIT = 5000;
const exec = promisify(execFile);
const ghList = async (args: readonly string[]): Promise<string> => (await exec("gh", [...args], { cwd: repoRoot, maxBuffer: 256 * 1024 * 1024 })).stdout;

// Closed issues are read too: a blocker clears only when the issue it names is closed as completed.
export async function loadIssues(list: (args: readonly string[]) => Promise<string> = ghList): Promise<Issue[]> {
  const raw = JSON.parse(
    await list(["issue", "list", "--state", "all", "--limit", String(LIMIT), "--json", "number,title,state,stateReason,labels,body"]),
  ) as GitHubIssue[];
  if (raw.length >= LIMIT) throw new Error(`gh returned ${raw.length} issues, the limit; raise LIMIT so no blocker reads as missing`);
  return fromGitHub(raw);
}

function line(issue: Issue): string {
  const deferred = issue.deferred === undefined ? "" : `  deferred: ${issue.deferred.split(".")[0]}`;
  const blockers = issue.blockedBy.length === 0 ? "" : `  blocked by ${issue.blockedBy.map((b) => `${b.ref} (${b.found ? b.status : "missing"})`).join(", ")}`;
  return `${issue.id.padEnd(6)} ${issue.status.padEnd(15)} ${issue.title}${deferred}${blockers}`;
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
    for (const issue of open) lines.push(line(issue));
    lines.push(`${issues.length} issues: ${open.length} open, ${issues.length - open.length} closed, ${frontier(issues).length} unblocked and open`);
  } else if (mode === "blockers") {
    const withBlockers = open.filter((issue) => issue.blockedBy.length > 0);
    for (const issue of withBlockers) lines.push(line(issue));
    lines.push(`${withBlockers.length} of ${open.length} open issues name a blocker`);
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
