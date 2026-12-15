// A Ticket's workspace: its own git worktree of the repository Main named (core create_ticket `workspace`). The host
// runs git here, at the boundary, and hands the core plain values: the repository root and branch when the Ticket is
// created, then the directory its Executor starts in and the repository's context files as prompt text.
//
// Git runs with the host's HOME, never an Executor shell's: the host's is the person's own, so a fetch uses the
// credentials the person's git already has, while an Executor's shell HOME is the agent home, which has none. Only the
// variables git needs pass, so a command the repository configures never sees the host's tokens; hooks and fsmonitor
// are off, so a hook an earlier Ticket wrote into the shared `.git` does not run as the host. A missing credential is an error,
// never a prompt nobody can answer.
//
// This is not a sandbox against the repository's own config (a filter, a credential helper or an ssh command in
// `.git/config`): an Executor's shell already runs as the same OS user with every file open to it, so a config it wrote
// gains it nothing it did not have. The stripped environment keeps the host's own variables out of what git runs.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { loadProjectContextFiles } from "@earendil-works/pi-coding-agent";
import type { ChangedFiles, PullFiles, TicketWorkspace, Workspaces } from "@pivot/core";
import { PROMPT_FILE_CAP, projectLayer, renderLayers } from "./prompts.ts";

class GitError extends Error {}

const ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SSH_AUTH_SOCK"];

function gitEnv(): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes" };
  for (const key of ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function git(cwd: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
  const argv = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", cwd, ...args];
  return new Promise((resolve, reject) => {
    execFile("git", argv, { env: gitEnv(), maxBuffer: 1024 * 1024, ...(signal === undefined ? {} : { signal }) }, (error, stdout, stderr) => {
      // The last lines carry the cause (authentication, host key, network) as well as git's own summary.
      if (error) reject(new GitError(stderr.trim().split("\n").filter((line) => line.trim() !== "").slice(-3).join(" ") || error.message));
      else resolve(stdout.trim());
    });
  });
}

const succeeds = (cwd: string, args: readonly string[], signal?: AbortSignal): Promise<boolean> => git(cwd, args, signal).then(() => true, () => false);

// The remote a fetch reads: `origin`, else the only remote; none for a repository that has no remote. Several remotes
// and no origin: which one holds the default branch is a guess, so without a named base the person is asked for one.
async function remoteOf(root: string, base: string | null, signal: AbortSignal): Promise<string | undefined> {
  const remotes = (await git(root, ["remote"], signal)).split("\n").filter((name) => name !== "");
  if (remotes.includes("origin")) return "origin";
  if (remotes.length > 1 && base === null) throw new GitError(`${root} has several remotes and none is origin: name a base`);
  return remotes.length === 1 ? remotes[0] : undefined;
}

// `dev` for a remote whose default branch is dev, asked of the remote itself: the clone's own record of it
// (`refs/remotes/origin/HEAD`) is set when the repository is cloned and goes stale when the default branch changes.
async function remoteDefault(root: string, remote: string, signal: AbortSignal): Promise<string> {
  const answer = await git(root, ["ls-remote", "--symref", remote, "HEAD"], signal).catch((error: Error) => {
    throw new GitError(`fetching ${remote} failed: ${error.message}`);
  });
  const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(answer)?.[1];
  if (branch === undefined) throw new GitError(`the default branch of ${remote} is unknown: it names no HEAD branch`);
  return branch;
}

// The lock reason `git worktree list` shows for the worktree at `cwd`: `git worktree add` locks a new worktree
// "initializing" and unlocks it only once its checkout is whole, so a crash in between leaves that reason behind.
async function lockOf(root: string, cwd: string, signal: AbortSignal): Promise<string | undefined> {
  // -z: NUL ends each line and an empty line each record, so a path with a newline or a quote is read as it is.
  const list = await git(root, ["worktree", "list", "--porcelain", "-z"], signal);
  const entry = list.split("\0\0").map((block) => block.split("\0")).find((lines) => lines[0] === `worktree ${realpathSync(cwd)}`);
  const locked = entry?.find((line) => line === "locked" || line.startsWith("locked "));
  return locked === undefined ? undefined : locked.slice("locked ".length);
}

// The repository's context files as the coding agent reads them for a session started in `cwd`, root first, kept to
// those inside the worktree: the directories above it are the Ticket's and the agent home's, not the repository's.
// Each is quoted as a project layer; one over the prompt file cap is named with its size instead.
function contextOf(cwd: string, agentDir: string): string {
  const inside = loadProjectContextFiles({ cwd, agentDir }).filter((file) => file.path.startsWith(cwd + sep) && file.content.trim().length > 0);
  return renderLayers(
    inside.map((file) =>
      projectLayer({
        source: file.path,
        text: file.content.length > PROMPT_FILE_CAP ? `(${file.content.length} characters, over the ${PROMPT_FILE_CAP} character cap of a prompt file: read the file itself.)` : file.content,
      }),
    ),
  );
}

// A worktree at `cwd` on the Ticket's branch, whole: its own top level (not a plain directory inside some other
// repository), of this repository, on the branch.
async function isTicketWorktree(cwd: string, root: string, branch: string, signal: AbortSignal): Promise<boolean> {
  const [top, common, head] = await Promise.all([
    git(cwd, ["rev-parse", "--show-toplevel"], signal).catch(() => ""),
    git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal).catch(() => ""),
    git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], signal).catch(() => ""),
  ]);
  const rootCommon = await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal);
  return top === realpathSync(cwd) && common === rootCommon && head === branch;
}

// Removes git's record of a worktree at `cwd` whose directory is gone (a crash during its making or its cleanup), and no
// other: `git worktree prune` would also drop the records of every other worktree whose directory is missing just now.
async function forgetWorktree(root: string, cwd: string, signal: AbortSignal): Promise<void> {
  const admin = join(await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal), "worktrees");
  if (!existsSync(admin) || !existsSync(dirname(cwd))) return;
  const gitFile = join(realpathSync(dirname(cwd)), basename(cwd), ".git");
  for (const name of readdirSync(admin)) {
    const recorded = join(admin, name, "gitdir");
    // git writes the path relative to the record itself when worktree.useRelativePaths is set.
    if (existsSync(recorded) && resolve(join(admin, name), readFileSync(recorded, "utf8").trim()) === gitFile) rmSync(join(admin, name), { recursive: true, force: true });
  }
}

// Idempotent: a worktree already at `<workDir>/<repository name>` on the Ticket's branch is reused as it is (a start
// phase run again after a crash, a later period). Otherwise the remote is fetched first, so the branch starts from what
// the remote has now rather than from the shared checkout's last pull, and a fetch that fails stops here instead of
// starting from something stale.
async function prepareWorktree(input: TicketWorkspace & { readonly workDir: string }, agentDir: string, signal: AbortSignal) {
  const cwd = join(input.workDir, basename(input.root));
  if (existsSync(cwd)) {
    if ((await lockOf(input.root, cwd, signal)) === "initializing") {
      // Half made by a crash, whatever git had written yet (`worktree remove` refuses one whose HEAD was never written):
      // the directory goes first and git's record of it, which holds the lock, last, so a crash in between leaves a
      // record the next prepare clears below. Then it is made again, on the branch when git had already created it.
      rmSync(cwd, { recursive: true, force: true });
    } else if (await isTicketWorktree(cwd, input.root, input.branch, signal)) {
      return { cwd, base: input.base ?? "the remote's default branch", context: contextOf(cwd, agentDir) };
    } else if (readdirSync(cwd).length === 0) {
      rmdirSync(cwd); // left by a crash before git registered the worktree
    } else {
      throw new GitError(`${cwd} exists and is not this ticket's worktree on ${input.branch}`);
    }
  }
  await forgetWorktree(input.root, cwd, signal);
  const remote = await remoteOf(input.root, input.base, signal);
  // With no named base the remote's default branch is fetched by name, so a clone whose fetch refspec leaves it out
  // still starts from what the remote has now.
  const defaultBranch = remote !== undefined && input.base === null ? await remoteDefault(input.root, remote, signal) : undefined;
  if (remote !== undefined) {
    const refspec = defaultBranch === undefined ? [] : [`+refs/heads/${defaultBranch}:refs/remotes/${remote}/${defaultBranch}`];
    await git(input.root, ["fetch", "--quiet", remote, ...refspec], signal).catch((error: Error) => {
      throw new GitError(`fetching ${remote} failed: ${error.message}`);
    });
  }
  // A branch that already exists (one the person named, or this Ticket's from a worktree since removed) is checked out
  // as it is; a new one starts at the base and tracks nothing, so a push never lands on the base's branch.
  if (await succeeds(input.root, ["show-ref", "--verify", "--quiet", `refs/heads/${input.branch}`], signal)) {
    await git(input.root, ["worktree", "add", "--", cwd, input.branch], signal);
    return { cwd, base: `the existing branch ${input.branch}`, context: contextOf(cwd, agentDir) };
  }
  const base = input.base ?? (defaultBranch === undefined ? "HEAD" : `${remote}/${defaultBranch}`);
  if (!(await succeeds(input.root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`], signal))) {
    throw new GitError(`the base ${base} names no commit`);
  }
  await git(input.root, ["worktree", "add", "--no-track", "-b", input.branch, "--", cwd, base], signal);
  return { cwd, base, context: contextOf(cwd, agentDir) };
}

// #694 (file-overlap.ts): what a branch changes, and what the repository's open pull requests change. The host runs
// these at the boundary the same way it runs git for a workspace; a branch with no commit yet, or a repository `gh`
// cannot read, answers an empty answer rather than an error, because the overlap is a warning and never a gate.

/** One command's answer, as the pull request read takes it; a test passes its own instead of reaching `gh`. */
export type GhCommand = (args: readonly string[], cwd: string) => Promise<{ readonly ok: boolean; readonly output: string }>;

const gh: GhCommand = (args, cwd) =>
  new Promise((resolve) => {
    execFile("gh", args, { cwd, env: { ...gitEnv(), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" }, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve({ ok: error === null, output: stdout });
    });
  });

const PULLS_ARGS = ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,headRefName,files"] as const;
const PULLS_EVERY_MS = 60_000;
const DIFF_CACHE_MAX = 200;

// `-z` output: NUL ends each path, so a path with a newline is one path.
function pathsOf(output: string): string[] {
  return output.split("\0").filter((path) => path !== "");
}

// The pull requests `gh pr list --json` printed. A field the answer does not carry, or an answer that is not JSON, reads
// as no pull requests: a warning that cannot be computed never fails the call that asked for it.
function pullsOf(output: string): PullFiles[] {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const pulls: PullFiles[] = [];
  for (const item of value) {
    if (item === null || typeof item !== "object") continue;
    const { number, headRefName, files } = item as Record<string, unknown>;
    if (typeof number !== "number" || typeof headRefName !== "string" || !Array.isArray(files)) continue;
    const paths = files.flatMap((file) => {
      if (typeof file === "string") return [file];
      const path = file !== null && typeof file === "object" ? (file as { path?: unknown }).path : undefined;
      return typeof path === "string" ? [path] : [];
    });
    pulls.push({ number, branch: headRefName, files: paths });
  }
  return pulls;
}

// The ref a branch with no named base is measured from: the remote's default branch as the clone records it
// (`refs/remotes/<remote>/HEAD`, origin first), read once per repository. Only a ref the remote itself answered is not
// known here: a fetch asks the network, and the overlap warning is not worth a network round trip on every check.
async function defaultRef(root: string, cache: Map<string, string | undefined>, signal?: AbortSignal): Promise<string | undefined> {
  if (cache.has(root)) return cache.get(root);
  const remotes = (await git(root, ["remote"], signal).catch(() => "")).split("\n").filter((name) => name !== "");
  const ordered = remotes.includes("origin") ? ["origin", ...remotes.filter((name) => name !== "origin")] : remotes;
  let found: string | undefined;
  for (const remote of ordered) {
    const ref = await git(root, ["symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`], signal).catch(() => "");
    if (ref !== "") {
      found = ref.replace(/^refs\/remotes\//, "");
      break;
    }
  }
  cache.set(root, found);
  return found;
}

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return "";
  }
};

// The paths a Ticket's worktree changes without committing them. Empty when the directory is not a worktree of this
// repository (a Ticket whose worktree could not be made works in its own directory) or git cannot read it.
async function uncommittedIn(root: string, worktree: string, signal?: AbortSignal): Promise<readonly string[]> {
  if (!existsSync(worktree)) return [];
  const cwd = real(worktree);
  const [common, rootCommon] = await Promise.all([
    git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal).catch(() => ""),
    git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal).catch(() => ""),
  ]);
  if (common === "" || real(common) !== real(rootCommon)) return [];
  const [changed, untracked] = await Promise.all([
    git(cwd, ["diff", "--name-only", "-z", "--no-renames", "HEAD"], signal).catch(() => ""),
    git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], signal).catch(() => ""),
  ]);
  return [...new Set([...pathsOf(changed), ...pathsOf(untracked)])].sort();
}

// What one branch changes against its base: its head commit, the paths its commits change since the merge base (both
// sides of a rename, `--no-renames`, so a path that moved away still counts), and its worktree's uncommitted ones. The
// committed paths are cached per (repository, merge base, head commit): an unchanged branch is diffed once, however many
// checks run while other Tickets work.
async function changedFilesIn(
  input: TicketWorkspace & { readonly worktree?: string },
  cache: { readonly diffs: Map<string, readonly string[]>; readonly defaults: Map<string, string | undefined> },
  signal?: AbortSignal,
): Promise<ChangedFiles | null> {
  const head = await git(input.root, ["rev-parse", "--verify", "--quiet", `${input.branch}^{commit}`], signal).catch(() => "");
  if (head === "") return null;
  const base = input.base ?? (await defaultRef(input.root, cache.defaults, signal)) ?? "HEAD";
  const mergeBase = await git(input.root, ["merge-base", base, head], signal).catch(() => "");
  const key = `${input.root}\0${mergeBase}\0${head}`;
  let committed = cache.diffs.get(key);
  if (committed === undefined) {
    // A branch that has not committed past its own merge base changes nothing: no diff to run at all.
    committed = mergeBase === "" || mergeBase === head ? [] : pathsOf(await git(input.root, ["diff", "--name-only", "-z", "--no-renames", mergeBase, head], signal).catch(() => ""));
    if (cache.diffs.size >= DIFF_CACHE_MAX) cache.diffs.clear();
    cache.diffs.set(key, committed);
  }
  const uncommitted = input.worktree === undefined ? [] : await uncommittedIn(input.root, input.worktree, signal);
  return { head, committed, uncommitted };
}

export function gitWorkspaces(options: { readonly agentDir: string; readonly gh?: GhCommand }): Workspaces {
  // One git operation per repository at a time: two Tickets starting together would otherwise race for the same ref and
  // index locks in the shared `.git`.
  const queues = new Map<string, Promise<unknown>>();
  const serial = <T>(root: string, work: () => Promise<T>): Promise<T> => {
    const run = (queues.get(root) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => undefined);
    queues.set(root, tail);
    void tail.then(() => {
      if (queues.get(root) === tail) queues.delete(root);
    });
    return run;
  };
  // #694: the file-overlap reads, cached so a check costs no scan it has already done: a branch's committed paths are
  // held per (repository, merge base, head commit), the remote's default branch once per repository, and the pull
  // request list for a minute, since `gh` is a network call.
  const diffs = new Map<string, readonly string[]>();
  const defaults = new Map<string, string | undefined>();
  const runGh = options.gh ?? gh;
  let pulls: { readonly root: string; readonly at: number; readonly list: readonly PullFiles[] } | undefined;
  let asking: { readonly root: string; readonly answer: Promise<readonly PullFiles[]> } | undefined;
  const openPulls = async (root: string): Promise<readonly PullFiles[]> => {
    const now = Date.now();
    if (pulls !== undefined && pulls.root === root && now - pulls.at < PULLS_EVERY_MS) return pulls.list;
    if (asking !== undefined && asking.root === root) return asking.answer;
    const answer = runGh([...PULLS_ARGS], root)
      .catch(() => ({ ok: false, output: "" }))
      .then((reply) => pullsOf(reply.ok ? reply.output : ""));
    asking = { root, answer };
    try {
      const list = await answer;
      pulls = { root, at: Date.now(), list };
      return list;
    } finally {
      if (asking?.answer === answer) asking = undefined;
    }
  };
  return {
    async resolve(input): Promise<TicketWorkspace> {
      if (!isAbsolute(input.path)) throw new GitError(`${input.path} is not an absolute path`);
      if (!existsSync(input.path)) throw new GitError(`${input.path} does not exist`);
      const root = await git(input.path, ["rev-parse", "--show-toplevel"]).catch(() => {
        throw new GitError(`${input.path} is not inside a git repository`);
      });
      const branch = input.branch ?? input.defaultBranch;
      if (!(await succeeds(root, ["check-ref-format", "--branch", branch]))) throw new GitError(`${branch} is not a valid branch name`);
      if (input.base !== undefined && (input.base === "" || input.base.startsWith("-") || /\s/.test(input.base))) throw new GitError(`${input.base} is not a valid base`);
      return { root: realpathSync(root), branch, base: input.base ?? null };
    },
    prepare: (input, signal) => serial(input.root, () => prepareWorktree(input, options.agentDir, signal)),
    changedFiles: (input, signal) => changedFilesIn(input, { diffs, defaults }, signal),
    openPulls: (input) => openPulls(input.root),
  };
}
