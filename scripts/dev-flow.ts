import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// How the development flow AGENTS.md prescribes actually runs: per pull request, how long it was open, how long CI took,
// how often a run was retried, how many failed within seconds (a billing stop's signature), and what the independent review found. GitHub is the record
// for all of it (an Executor's own account of its PR is not read); review findings come from the PR body's line
// `Review findings: high N, medium N, low N`, which PRs written to the workflow carry. Read-only: `gh` list and GET calls only.
// `npm run dev-flow [-- --limit N]`.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface GitHubPr {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly headRefName: string;
  /** `owner/name` of the repository the PR's branch lives in; null when GitHub no longer knows it (a deleted fork). */
  readonly headRepository: string | null;
  readonly createdAt: string;
  readonly mergedAt?: string | null;
  readonly closedAt?: string | null;
  readonly body: string;
}

export interface GitHubRun {
  readonly headBranch: string;
  /** `owner/name` of the repository the run's branch lives in. */
  readonly headRepository: string | null;
  /** PR numbers GitHub links the run to; empty for a run from a fork. */
  readonly pullRequests: readonly number[];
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

// A run belongs to a PR only while the PR was open, so a branch reused by a later PR gives each PR only its own runs.
// Within that window GitHub's own link decides; a run from a fork has none, so it goes to the PR whose head repository
// and branch it shares. A branch name alone is not enough: two forks can both push `fix`. A run that fits no PR, or
// more than one, is counted as unattributed rather than guessed.
function attributeRuns(prs: readonly GitHubPr[], runs: readonly GitHubRun[], now: number): { byPr: Map<number, GitHubRun[]>; unattributed: number } {
  const openDuring = (pr: GitHubPr, run: GitHubRun): boolean => {
    const ended = pr.mergedAt ?? pr.closedAt;
    const at = Date.parse(run.createdAt);
    return at >= Date.parse(pr.createdAt) && at <= (ended ? Date.parse(ended) : now);
  };
  const byPr = new Map<number, GitHubRun[]>();
  let unattributed = 0;
  for (const run of runs) {
    if (run.event !== "pull_request") continue;
    const owners =
      run.pullRequests.length > 0
        ? prs.filter((pr) => run.pullRequests.includes(pr.number) && openDuring(pr, run))
        : prs.filter((pr) => pr.headRepository !== null && pr.headRepository === run.headRepository && pr.headRefName === run.headBranch && openDuring(pr, run));
    const owner = owners.length === 1 ? owners[0] : undefined;
    if (owner === undefined) unattributed += 1;
    else byPr.set(owner.number, [...(byPr.get(owner.number) ?? []), run]);
  }
  return { byPr, unattributed };
}

// `truncated`: the run list reached its fetch limit, so runs older than the oldest fetched one are missing.
export function flowRows(
  prs: readonly GitHubPr[],
  runs: readonly GitHubRun[],
  options: { readonly now?: number; readonly truncated?: boolean } = {},
): { rows: FlowRow[]; unattributed: number } {
  const oldestRun = runs.reduce((oldest, run) => Math.min(oldest, Date.parse(run.createdAt)), Number.POSITIVE_INFINITY);
  const { byPr, unattributed } = attributeRuns(prs, runs, options.now ?? Date.now());
  const rows = prs.map((pr) => {
    const ended = pr.mergedAt ?? pr.closedAt;
    const from = Date.parse(pr.createdAt);
    const own = byPr.get(pr.number) ?? [];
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
  return { rows, unattributed };
}

const hours = (ms: number | undefined): string => (ms === undefined ? "-" : ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)}h` : `${Math.round(ms / 60_000)}m`);

export function formatFlow(rows: readonly FlowRow[], unattributed: number): string[] {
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
    ...(unattributed === 0 ? [] : [`  ${unattributed} pull_request runs fit no listed PR, or more than one, and are not counted above`]),
    `  review findings on ${reviewed.length} PRs: high ${reviewed.reduce((total, row) => total + (row.findings?.high ?? 0), 0)}, medium ${reviewed.reduce((total, row) => total + (row.findings?.medium ?? 0), 0)}, low ${reviewed.reduce((total, row) => total + (row.findings?.low ?? 0), 0)}`,
  );
  return lines;
}

async function gh<T>(args: readonly string[]): Promise<T> {
  const { stdout } = await promisify(execFile)("gh", [...args], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout) as T;
}

interface PrJson extends Omit<GitHubPr, "headRepository"> {
  readonly headRepository: { readonly nameWithOwner: string } | null;
}

interface RunJson {
  readonly head_branch: string;
  readonly head_repository: { readonly full_name: string } | null;
  readonly pull_requests: readonly { readonly number: number }[];
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly run_attempt: number;
}

// `gh run list` carries neither the head repository nor GitHub's PR link, so runs come from the REST API a page at a time.
async function fetchRuns(limit: number): Promise<GitHubRun[]> {
  const runs: GitHubRun[] = [];
  for (let page = 1; runs.length < limit; page += 1) {
    const { workflow_runs: batch } = await gh<{ workflow_runs: RunJson[] }>(["api", `repos/{owner}/{repo}/actions/runs?per_page=100&page=${page}`]);
    for (const run of batch.slice(0, limit - runs.length)) {
      runs.push({
        headBranch: run.head_branch,
        headRepository: run.head_repository?.full_name ?? null,
        pullRequests: run.pull_requests.map((linked) => linked.number),
        event: run.event,
        status: run.status,
        conclusion: run.conclusion ?? "",
        createdAt: run.created_at,
        updatedAt: run.updated_at,
        attempt: run.run_attempt,
      });
    }
    if (batch.length < 100) break;
  }
  return runs;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--limit");
  const limit = at >= 0 ? Number(process.argv[at + 1]) : 50;
  const prJson = await gh<PrJson[]>(["pr", "list", "--state", "all", "--limit", String(limit), "--json", "number,title,state,headRefName,headRepository,createdAt,mergedAt,closedAt,body"]);
  const prs = prJson.map((pr) => ({ ...pr, headRepository: pr.headRepository?.nameWithOwner ?? null }));
  const runLimit = limit * 8;
  const runs = await fetchRuns(runLimit);
  const { rows, unattributed } = flowRows(prs, runs, { truncated: runs.length >= runLimit });
  for (const line of formatFlow(rows, unattributed)) console.log(line);
}
