#!/usr/bin/env node
// The one supported way to merge pull requests into dev, so the steps each merge Ticket used to re-script (read the
// reviews, rebase the stack, resolve CHANGELOG, check, merge, pull) happen the same way every time.
//
//   npm run merge -- <PR> [<PR>...] [--allow-draft=<PR>[,<PR>]] [--gate-only] [--pull=<checkout>] [--workdir=<dir>]
//
// 1. Gate: refuses the whole batch if any PR's latest review requests changes or leaves a high or medium finding open,
//    is a draft (unless --allow-draft names it), is not open, lives in a fork, or targets a branch other than dev or
//    another batch PR's branch. It prints why, and notes what does not stop the merge (no GitHub review, CI absent).
// 2. Rebases the batch in dependency order onto origin/dev in a temporary worktree. CHANGELOG.md merges with git's union
//    driver; any other conflict stops the run before anything is pushed.
// 3. Runs `npm run check:dev` once on the batch tip, against dev as it was before the batch: the cheap whole-tree checks and
//    the tests the batch's changes reach, not a full check per PR. When it fails in tests it runs once more, and passes
//    with the failed tests reported as flaky if the second run is green.
// 4. Per PR, in order: reads its gate again and stops if it no longer passes, its head or base moved, or dev changed
//    outside the batch since the check; rebases onto the fresh origin/dev (GitHub's rebase merge rewrites SHAs, so a stacked PR cannot keep
//    its parent's local commits), pushes the head to the PR's own branch with --force-with-lease, retargets a stacked PR
//    to dev, and runs `gh pr merge --rebase --match-head-commit`. Never squash.
// 5. Pulls the checkout named by --pull or PIVOT_MERGE_PULL with --ff-only, when one is given.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE, failingTestFiles, type GateOptions, gate, gateNotes, latestVerdicts, mergeOrder, type PullRequest } from "./merge-gate.ts";

const FIELDS = "number,title,state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,reviews,statusCheckRollup";
const ORIGIN_BASE = `refs/remotes/origin/${BASE}`;

interface Options {
  readonly numbers: readonly number[];
  readonly allowDraft: ReadonlySet<number>;
  readonly gateOnly: boolean;
  readonly pull: string | undefined;
  readonly workdir: string | undefined;
}

/** One PR of the batch: its own commits are `ownBase..pr.headRefOid`. */
interface Planned {
  readonly pr: PullRequest;
  readonly ownBase: string;
}

/** A checked PR: the tree dev must hold before it merges, and the tree it must leave. */
interface Step {
  readonly item: Planned;
  readonly before: string;
  readonly after: string;
}

function run(command: string, args: readonly string[], cwd: string, input?: string): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${result.stderr}${result.stdout}`.trim());
  return result.stdout.trim();
}

export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv): Options {
  const numbers: number[] = [];
  const allowDraft = new Set<number>();
  let gateOnly = false;
  let pull = env.PIVOT_MERGE_PULL || undefined;
  let workdir: string | undefined;
  for (const arg of argv) {
    const [flag, value] = arg.split(/=(.*)/s);
    if (/^#?\d+$/.test(arg)) numbers.push(Number(arg.replace("#", "")));
    else if (flag === "--allow-draft" && value) for (const n of value.split(",")) allowDraft.add(Number(n.replace("#", "")));
    else if (arg === "--gate-only") gateOnly = true;
    else if (flag === "--pull" && value) pull = value;
    else if (flag === "--workdir" && value) workdir = value;
    else throw new Error(`unknown argument ${arg}; usage: npm run merge -- <PR>... [--allow-draft=<PR>,...] [--gate-only] [--pull=<checkout>] [--workdir=<dir>]`);
  }
  if (numbers.length === 0) throw new Error("name at least one pull request: npm run merge -- <PR> [<PR>...]");
  return { numbers, allowDraft, gateOnly, pull, workdir };
}

// Fetch dev and every head, and make sure each head is still the commit the reviews were read against.
function fetchBatch(repo: string, prs: readonly PullRequest[]): void {
  const specs = [`+refs/heads/${BASE}:${ORIGIN_BASE}`, ...prs.map((pr) => `+refs/heads/${pr.headRefName}:refs/remotes/origin/${pr.headRefName}`)];
  run("git", ["fetch", "--quiet", "origin", ...specs], repo);
  for (const pr of prs) {
    const fetched = run("git", ["rev-parse", `refs/remotes/origin/${pr.headRefName}`], repo);
    if (fetched !== pr.headRefOid) throw new Error(`#${pr.number}'s branch moved while it was read (${pr.headRefOid.slice(0, 8)} -> ${fetched.slice(0, 8)}); run again.`);
  }
}

const view = (repo: string, number: number): PullRequest => JSON.parse(run("gh", ["pr", "view", String(number), "--json", FIELDS], repo)) as PullRequest;
const treeOf = (repo: string, commit: string): string => run("git", ["rev-parse", `${commit}^{tree}`], repo);

// A stacked PR's own commits start where its parent's head is. A child whose parent was rebased without it would replay
// the parent's old commits, so it has to be restacked first.
function plan(repo: string, ordered: readonly PullRequest[]): Planned[] {
  return ordered.map((pr) => {
    const parent = ordered.find((other) => other.headRefName === pr.baseRefName);
    const ownBase = run("git", ["merge-base", parent?.headRefOid ?? ORIGIN_BASE, pr.headRefOid], repo);
    if (parent !== undefined && ownBase !== parent.headRefOid) {
      throw new Error(`#${pr.number} is not on #${parent.number}'s current head; rebase it onto ${parent.headRefName}, push, and run again. Nothing was merged.`);
    }
    return { pr, ownBase };
  });
}

// Commit -> patch id with no context lines, so a rebase that only moved a hunk (a CHANGELOG line) keeps the id.
function patchIds(repo: string, range: string): Map<string, string> {
  const patches = run("git", ["log", "-p", "-U0", "--format=commit %H", range], repo);
  const ids = run("git", ["patch-id", "--stable"], repo, `${patches}\n`);
  return new Map(ids.split("\n").filter(Boolean).map((line) => line.split(" ").reverse() as [string, string]));
}

/** A note naming the head commits whose change the latest verdict did not see, when there are any. */
function sinceReview(repo: string, { pr, ownBase }: Planned): string | undefined {
  const reviewed = latestVerdicts(pr.reviews).at(-1)?.commit?.oid;
  if (reviewed === undefined || reviewed === pr.headRefOid) return undefined;
  const present = (): boolean => spawnSync("git", ["cat-file", "-e", `${reviewed}^{commit}`], { cwd: repo }).status === 0;
  if (!present() && spawnSync("git", ["fetch", "--quiet", "origin", reviewed], { cwd: repo }).status !== 0) {
    return `the reviewed commit ${reviewed.slice(0, 8)} is gone from GitHub, so changes since the review are unknown.`;
  }
  const seen = new Set(patchIds(repo, `${run("git", ["merge-base", ORIGIN_BASE, reviewed], repo)}..${reviewed}`).values());
  const unseen = [...patchIds(repo, `${ownBase}..${pr.headRefOid}`)].filter(([, id]) => !seen.has(id)).map(([commit]) => commit.slice(0, 8));
  return unseen.length === 0 ? undefined : `${unseen.length} commit(s) changed since the latest review on ${reviewed.slice(0, 8)}: ${unseen.join(", ")}.`;
}

function printGate(repo: string, planned: readonly Planned[], options: Options): boolean {
  const batchHeads = new Set(planned.map(({ pr }) => pr.headRefName));
  let refused = false;
  for (const item of planned) {
    const { pr } = item;
    const reasons = gate(pr, { batchHeads, allowDraft: options.allowDraft });
    refused ||= reasons.length > 0;
    console.log(`#${pr.number} ${pr.title}: ${reasons.length === 0 ? "may merge" : "REFUSED"}`);
    for (const reason of reasons) console.log(`  refused: ${reason}`);
    const since = reasons.length === 0 ? sinceReview(repo, item) : undefined;
    for (const note of since === undefined ? gateNotes(pr) : [since, ...gateNotes(pr)]) console.log(`  note: ${note}`);
  }
  return !refused;
}

function rebase(tree: string, attributes: string, tip: string, { pr, ownBase }: Planned): string {
  const args = ["-c", `core.attributesFile=${attributes}`, "rebase", "--quiet", "--onto", tip, ownBase, pr.headRefOid];
  if (spawnSync("git", args, { cwd: tree, encoding: "utf8" }).status === 0) return run("git", ["rev-parse", "HEAD"], tree);
  const files = spawnSync("git", ["diff", "--name-only", "--diff-filter=U"], { cwd: tree, encoding: "utf8" }).stdout.trim().split("\n");
  spawnSync("git", ["rebase", "--abort"], { cwd: tree });
  throw new Error(`#${pr.number} conflicts with ${BASE} in ${files.join(", ") || "its commits"}; rebase it by hand, push, and run again.`);
}

function checkOnce(tree: string, base: string, logPath: string): Promise<{ ok: boolean; output: string }> {
  const log = createWriteStream(logPath, { flags: "a" });
  const child = spawn("npm", ["run", "check:dev", "--", "--base", base], { cwd: tree, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const tee = (chunk: Buffer): void => {
    output += chunk.toString();
    process.stdout.write(chunk);
    log.write(chunk);
  };
  child.stdout.on("data", tee);
  child.stderr.on("data", tee);
  return new Promise((done) => child.on("close", (code) => log.end(() => done({ ok: code === 0, output }))));
}

/** One check of what the batch reaches; a run that fails in tests gets one more run, and the tests it then passes are flaky. */
async function check(tree: string, base: string, workdir: string): Promise<string[]> {
  const logPath = join(workdir, "check.log");
  console.log(`\nInstalling and running npm run check:dev on the batch tip against ${base.slice(0, 8)} (log: ${logPath})`);
  run("npm", ["ci", "--no-audit", "--no-fund", "--prefer-offline"], tree);
  const first = await checkOnce(tree, base, logPath);
  if (first.ok) return [];
  const failed = failingTestFiles(first.output);
  if (failed.length === 0) throw new Error(`npm run check:dev failed outside the tests; nothing was merged. Log: ${logPath}`);
  console.log(`\nnpm run check:dev failed in ${failed.join(", ")}; running it once more to tell flaky from broken.`);
  const second = await checkOnce(tree, base, logPath);
  if (!second.ok) throw new Error(`npm run check:dev failed twice (${failingTestFiles(second.output).join(", ") || "outside the tests"}); nothing was merged. Log: ${logPath}`);
  return failed;
}

async function ghMerge(repo: string, pr: PullRequest, head: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const result = spawnSync("gh", ["pr", "merge", String(pr.number), "--rebase", "--match-head-commit", head], { cwd: repo, encoding: "utf8" });
    if (result.status === 0) return;
    // GitHub computes mergeability after a push; a merge right after the force-push can be turned away once or twice.
    if (attempt === 5) throw new Error(`gh pr merge #${pr.number} failed: ${result.stderr.trim()}`);
    await new Promise((wait) => setTimeout(wait, 3000));
  }
}

// The check can take many minutes, so the gate is read again just before the merge, and dev must still be where the
// check left it: a review, a push or a retarget in the meantime stops the batch instead of merging what was not checked.
function recheck(repo: string, { item, before }: Step, options: GateOptions): PullRequest {
  const fresh = view(repo, item.pr.number);
  const reasons = gate(fresh, options);
  if (fresh.headRefOid !== item.pr.headRefOid) reasons.push(`its head moved to ${fresh.headRefOid.slice(0, 8)} after the check.`);
  if (fresh.baseRefName !== item.pr.baseRefName && fresh.baseRefName !== BASE) reasons.push(`its base changed to ${fresh.baseRefName}.`);
  run("git", ["fetch", "--quiet", "origin", `+refs/heads/${BASE}:${ORIGIN_BASE}`], repo);
  if (treeOf(repo, ORIGIN_BASE) !== before) reasons.push(`${BASE} changed outside this batch after the check.`);
  if (reasons.length > 0) throw new Error(`#${fresh.number} no longer may merge: ${reasons.join(" ")} Run again.`);
  return fresh;
}

async function mergeOne(repo: string, tree: string, attributes: string, step: Step, options: GateOptions): Promise<void> {
  const pr = recheck(repo, step, options);
  const head = rebase(tree, attributes, ORIGIN_BASE, step.item);
  if (treeOf(tree, head) !== step.after) throw new Error(`#${pr.number} rebased onto ${BASE} differs from the checked tree. Run again.`);
  if (head !== pr.headRefOid) {
    const lease = `--force-with-lease=refs/heads/${pr.headRefName}:${pr.headRefOid}`;
    run("git", ["push", "--quiet", lease, "origin", `${head}:refs/heads/${pr.headRefName}`], tree);
  }
  if (pr.baseRefName !== BASE) run("gh", ["pr", "edit", String(pr.number), "--base", BASE], repo);
  if (pr.isDraft) run("gh", ["pr", "ready", String(pr.number)], repo);
  await ghMerge(repo, pr, head);
  console.log(`merged #${pr.number} at ${head.slice(0, 8)}`);
  // GitHub pins the head, not dev: a push landing between the recheck and the merge is only found here, after the fact.
  run("git", ["fetch", "--quiet", "origin", `+refs/heads/${BASE}:${ORIGIN_BASE}`], repo);
  if (treeOf(repo, ORIGIN_BASE) !== step.after) throw new Error(`${BASE} took another change while #${pr.number} merged, so it no longer holds the checked tree; check ${BASE} before merging more.`);
}

async function mergeAll(repo: string, tree: string, attributes: string, steps: readonly Step[], options: GateOptions): Promise<void> {
  const merged: number[] = [];
  for (const step of steps) {
    try {
      await mergeOne(repo, tree, attributes, step, options);
      merged.push(step.item.pr.number);
    } catch (error) {
      const rest = steps.filter(({ item }) => !merged.includes(item.pr.number)).map(({ item }) => `#${item.pr.number}`);
      throw new Error(`${(error as Error).message}\nmerged: ${merged.map((n) => `#${n}`).join(", ") || "none"}; not merged: ${rest.join(", ")}`);
    }
  }
}

function pull(checkout: string): void {
  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], checkout);
  if (branch !== BASE) throw new Error(`the checkout to pull is on ${branch}, not ${BASE}; pull it by hand.`);
  run("git", ["pull", "--quiet", "--ff-only", "origin", BASE], checkout);
  console.log(`pulled ${BASE} into the configured checkout (${run("git", ["rev-parse", "--short", "HEAD"], checkout)})`);
}

async function mergeBatch(repo: string, planned: readonly Planned[], options: Options): Promise<void> {
  const workdir = options.workdir ?? mkdtempSync(join(tmpdir(), "pivot-merge-"));
  mkdirSync(workdir, { recursive: true });
  const tree = join(workdir, "tree");
  const attributes = join(workdir, "attributes");
  writeFileSync(attributes, "CHANGELOG.md merge=union\n");
  run("git", ["worktree", "add", "--quiet", "--detach", tree, ORIGIN_BASE], repo);
  try {
    const start = run("git", ["rev-parse", ORIGIN_BASE], repo);
    let tip = start;
    const steps: Step[] = [];
    for (const item of planned) {
      const before = treeOf(repo, tip);
      tip = rebase(tree, attributes, tip, item);
      steps.push({ item, before, after: treeOf(repo, tip) });
    }
    const flaky = await check(tree, start, workdir);
    console.log(flaky.length === 0 ? "\nnpm run check:dev passed." : `\nnpm run check:dev passed on the second run; flaky: ${flaky.join(", ")}`);
    await mergeAll(repo, tree, attributes, steps, { batchHeads: new Set(planned.map(({ pr }) => pr.headRefName)), allowDraft: options.allowDraft });
    console.log(`${BASE} now holds exactly the tree that was checked.`);
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", tree], { cwd: repo });
  }
  if (options.pull !== undefined) pull(resolve(options.pull));
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseArgs(argv, process.env);
  const repo = run("git", ["rev-parse", "--show-toplevel"], process.cwd());
  const prs = options.numbers.map((n) => view(repo, n));
  const ordered = mergeOrder(prs);
  fetchBatch(repo, ordered);
  const planned = plan(repo, ordered);
  console.log(`Merge order: ${planned.map(({ pr }) => `#${pr.number}`).join(", ")}`);
  if (!printGate(repo, planned, options)) {
    console.log("\nNothing was merged.");
    return 1;
  }
  if (options.gateOnly) return 0;
  await mergeBatch(repo, planned, options);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: Error) => {
      console.error(`\n${error.message}`);
      process.exit(1);
    },
  );
}
