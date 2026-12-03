import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// How the development flow AGENTS.md prescribes actually runs: per pull request, how long it was open, how long CI took,
// how often a run was retried, how many failed within seconds (a billing stop's signature), and what the independent review found. GitHub is the record
// for all of it (an Executor's own account of its PR is not read); review findings come from the PR body's line
// `Review findings: high N, medium N, low N`, which PRs written to the workflow carry. Read-only: `gh` list calls only.
// `npm run dev-flow [-- --limit N]`.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface GitHubPr {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly headRefName: string;
  readonly createdAt: string;
  readonly mergedAt?: string | null;
  readonly closedAt?: string | null;
  readonly body: string;
}

export interface GitHubRun {
  readonly headBranch: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly attempt: number;
}

export interface Findings {
  readonly high: number;
  readonly medium: number;
  readonly low: number;
}

export interface FlowRow {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly openMs?: number;
  readonly runs: number;
  /** First run created to last run updated, over the PR's runs. */
  readonly ciMs?: number;
  /** Runs GitHub re-ran (attempt > 1). */
  readonly reruns: number;
  readonly failed: number;
  /**
   * Failed runs that ended within 10 s of being created: in this repository the billing stop's signature (no job ran),
   * but a job failing that fast would count too, so the name says what is measured, not why.
   */
  readonly fastFailed: number;
  /** False when the PR is older than the oldest run fetched: its runs may be cut off by the fetch limit. */
  readonly complete: boolean;
  readonly findings?: Findings;
}

const FINDINGS_RE = /Review findings:\s*high\s+(\d+),\s*medium\s+(\d+),\s*low\s+(\d+)/i;

export function findingsOf(body: string): Findings | undefined {
  const match = FINDINGS_RE.exec(body);
  return match === null ? undefined : { high: Number(match[1]), medium: Number(match[2]), low: Number(match[3]) };
}

// `gh run list` has no PR number, so a run belongs to a PR by its branch and by falling inside the PR's life: a branch
// reused by a later PR gives each PR only the runs made while it was open.
// `truncated`: the run list reached its fetch limit, so runs older than the oldest fetched one are missing.
export function flowRows(prs: readonly GitHubPr[], runs: readonly GitHubRun[], options: { readonly now?: number; readonly truncated?: boolean } = {}): FlowRow[] {
  const now = options.now ?? Date.now();
  const oldestRun = runs.reduce((oldest, run) => Math.min(oldest, Date.parse(run.createdAt)), Number.POSITIVE_INFINITY);
  return prs.map((pr) => {
    const ended = pr.mergedAt ?? pr.closedAt;
    const from = Date.parse(pr.createdAt);
    const to = ended ? Date.parse(ended) : now;
    const own = runs.filter((run) => run.headBranch === pr.headRefName && run.event === "pull_request" && Date.parse(run.createdAt) >= from && Date.parse(run.createdAt) <= to);
    const firstRun = Math.min(...own.map((run) => Date.parse(run.createdAt)));
    const lastRun = Math.max(...own.map((run) => Date.parse(run.updatedAt)));
    const findings = findingsOf(pr.body);
    return {
      number: pr.number,
      title: pr.title,
      state: pr.mergedAt ? "merged" : pr.state.toLowerCase(),
      ...(ended ? { openMs: Date.parse(ended) - Date.parse(pr.createdAt) } : {}),
      runs: own.length,
      ...(own.length === 0 ? {} : { ciMs: lastRun - firstRun }),
      reruns: own.filter((run) => run.attempt > 1).length,
      failed: own.filter((run) => run.conclusion === "failure").length,
      fastFailed: own.filter((run) => run.conclusion === "failure" && Date.parse(run.updatedAt) - Date.parse(run.createdAt) < 10_000).length,
      complete: options.truncated !== true || from >= oldestRun,
      ...(findings === undefined ? {} : { findings }),
    };
  });
}

const hours = (ms: number | undefined): string => (ms === undefined ? "-" : ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)}h` : `${Math.round(ms / 60_000)}m`);

export function formatFlow(rows: readonly FlowRow[]): string[] {
  const lines = ["  pr     state   open    ci    runs rerun fail fail<10s review(h/m/l)  title     (* runs may be cut off by --limit)"];
  for (const row of rows) {
    const review = row.findings === undefined ? "-" : `${row.findings.high}/${row.findings.medium}/${row.findings.low}`;
    lines.push(`  #${`${row.number}${row.complete ? "" : "*"}`.padEnd(5)} ${row.state.padEnd(7)} ${hours(row.openMs).padStart(5)} ${hours(row.ciMs).padStart(5)} ${String(row.runs).padStart(5)} ${String(row.reruns).padStart(5)} ${String(row.failed).padStart(4)} ${String(row.fastFailed).padStart(8)} ${review.padStart(13)}  ${row.title.slice(0, 70)}`);
  }
  const merged = rows.filter((row) => row.state === "merged");
  const reviewed = rows.filter((row) => row.findings !== undefined);
  const sum = (pick: (row: FlowRow) => number) => rows.reduce((total, row) => total + pick(row), 0);
  lines.push(
    `  ${rows.length} PRs, ${merged.length} merged; runs ${sum((row) => row.runs)}, reruns ${sum((row) => row.reruns)}, failed ${sum((row) => row.failed)}, failed within 10 s ${sum((row) => row.fastFailed)}`,
    `  review findings on ${reviewed.length} PRs: high ${reviewed.reduce((total, row) => total + (row.findings?.high ?? 0), 0)}, medium ${reviewed.reduce((total, row) => total + (row.findings?.medium ?? 0), 0)}, low ${reviewed.reduce((total, row) => total + (row.findings?.low ?? 0), 0)}`,
  );
  return lines;
}

async function gh<T>(args: readonly string[]): Promise<T> {
  const { stdout } = await promisify(execFile)("gh", [...args], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout) as T;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--limit");
  const limit = at >= 0 ? Number(process.argv[at + 1]) : 50;
  const prs = await gh<GitHubPr[]>(["pr", "list", "--state", "all", "--limit", String(limit), "--json", "number,title,state,headRefName,createdAt,mergedAt,closedAt,body"]);
  const runLimit = limit * 8;
  const runs = await gh<GitHubRun[]>(["run", "list", "--limit", String(runLimit), "--json", "headBranch,event,status,conclusion,createdAt,updatedAt,attempt"]);
  for (const line of formatFlow(flowRows(prs, runs, { truncated: runs.length >= runLimit }))) console.log(line);
}
