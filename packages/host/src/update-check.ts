// Whether this checkout is behind its origin, and what an update would need afterwards. Read-only: it fetches, counts
// and compares; it never pulls, installs, builds or restarts (that is the next change). The shape is Ultimate's update
// check, with Pivot's own layers: a free local recount, one `git fetch origin` an hour shared by every Pivot running
// from the same checkout, and the count a person reads in the console's header.

import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

/** One `git fetch origin` per checkout per hour, however many Pivots run from it. */
export const FETCH_EVERY_MS = 60 * 60_000;
/** How old a state may be before it is counted again from the local refs. A read never costs a fetch by itself. */
export const CHECK_EVERY_MS = 5 * 60_000;
/** A lock file this old belonged to a process that died holding it. */
export const LOCK_STALE_MS = 10 * 60_000;
/**
 * One git command's own limit, at the boundary. A remote that accepts a connection and then says nothing must not hold
 * `/api/update` open for the life of the process, so git is killed and the read carries its refusal instead of waiting.
 */
export const GIT_TIMEOUT_MS = 60_000;

/** Commits the header chip lists, and the changelog bullets beside them: what a person reads, not the whole range. */
const COMMITS = 5;
const NOTES = 5;
const GIT_MAX_BYTES = 8 * 1024 * 1024;
const LOCK_NAME = "pivot-update.lock";
const CONSOLE_DIR = "packages/console";
// A change here swaps the process (docs/environments.md, "Changes apply while it runs").
const RESTART_DIRS = ["packages/core/", "packages/host/", "packages/extension-api/", "extensions/"];
// The files a root install reads, and every manifest: the lock, the workspace it resolves, and a `package.json` at any
// depth. A change to one of them needs `pnpm install` before the tree it produced matches. A lock nested inside the
// tree is not the workspace's (pnpm reads one lockfile per workspace root), so it needs no install at the root.
const DEPS_FILE = /^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml)$|(?:^|\/)package\.json$/;
const LOCK_FILE = "pnpm-lock.yaml";
const INSTALLED_LOCK = "node_modules/.pnpm/lock.yaml";
const UNRELEASED = /^##\s+unreleased\s*$/i;
const HEADING = /^##\s/;
const BULLET = /^[-*]\s+(.*)$/;
const CONTINUES = /^\s{2,}(\S.*)$/;

/** What an update to a set of changed paths needs afterwards, in the order it is done. */
export type UpdateNeed = "deps" | "console" | "restart";

/** Why nothing could be compared with origin. */
export type UpdateProblem = "detached" | "no-upstream" | "git-failed";

export interface UpdateCommit {
  readonly sha: string;
  readonly subject: string;
}

/**
 * What the host knows about an update. `kind` says what this tree is: a `checkout` compares itself with its origin, a
 * `release` is an installed release (`pivot check` compares those with the newest published one), `none` is a tree that
 * is neither, and `off` is the check switched off (`update.check: false`).
 */
export interface UpdateState {
  readonly kind: "checkout" | "release" | "none" | "off";
  readonly branch?: string;
  /** Commits on `origin/<branch>` that this checkout lacks, as of the last fetch. */
  readonly behind: number;
  /** Commits here that `origin/<branch>` lacks: with any of these an update is not a fast-forward. */
  readonly ahead: number;
  readonly commits: readonly UpdateCommit[];
  /** The `## Unreleased` bullets `CHANGELOG.md` gained in the range: what a person gets, in its own words. */
  readonly notes: readonly string[];
  readonly needs: readonly UpdateNeed[];
  /** `pnpm-lock.yaml` is not the lock `node_modules` was installed from: `pnpm install` is owed. */
  readonly installOwed: boolean;
  /** The console page is older than the `packages/console` it is built from: a build is owed. */
  readonly buildOwed: boolean;
  /** When origin was last reached from this checkout; absent when it never was. */
  readonly fetchedAt?: number;
  readonly checkedAt: number;
  readonly problem?: UpdateProblem;
  /** The fetch did not reach origin: the counts are the last fetch's, not this hour's. */
  readonly fetchError?: string;
  /** Git's own last words, for the problem named. */
  readonly detail?: string;
}

/** Nothing was read: `update.check` is off, and the header has nothing to draw. */
export function updateOff(): UpdateState {
  return { kind: "off", behind: 0, ahead: 0, commits: [], notes: [], needs: [], installOwed: false, buildOwed: false, checkedAt: 0 };
}

/** One git command in the checkout; stdout, or git's failure. */
export type Git = (...args: readonly string[]) => Promise<string>;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// A check never waits for a person: no terminal prompt, and an SSH remote in batch mode, so a passphrase or an unknown
// host key is a failure rather than a request nobody answers. A GIT_SSH_COMMAND the host already set is left alone.
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  env.GIT_SSH_COMMAND ??= "ssh -o BatchMode=yes";
  return env;
}

function gitIn(root: string): Git {
  return (...args) =>
    new Promise((done, fail) => {
      execFile(
        "git",
        [...args],
        { cwd: root, env: gitEnv(), maxBuffer: GIT_MAX_BYTES, timeout: GIT_TIMEOUT_MS, killSignal: "SIGKILL" },
        (error, stdout) => (error === null ? done(stdout) : fail(error)),
      );
    });
}

async function mtimeOf(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return undefined;
  }
}

/**
 * The newest mtime under a directory. A build writes the page and its assets, and a pull rewrites the source files it
 * changed, so comparing the two says whether what is on disk came from what is on disk.
 */
async function newestUnder(dir: string, skip: (path: string) => boolean = () => false): Promise<number | undefined> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { recursive: true, withFileTypes: true });
  } catch {
    return undefined;
  }
  let newest: number | undefined;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (skip(path)) continue;
    const at = await mtimeOf(path);
    if (at !== undefined && (newest === undefined || at > newest)) newest = at;
  }
  return newest;
}

/**
 * What an update over these paths needs afterwards, in the order it is done: the install, the page's build, then the
 * process swap. One path can name two (`packages/console/package.json` needs the install and the build).
 */
export function classifyPaths(paths: Iterable<string>): readonly UpdateNeed[] {
  let deps = false;
  let page = false;
  let restart = false;
  for (const path of paths) {
    const file = path.replace(/^\.\//, "");
    if (DEPS_FILE.test(file)) deps = true;
    if (file.startsWith(`${CONSOLE_DIR}/`)) page = true;
    else if (RESTART_DIRS.some((dir) => file.startsWith(dir))) restart = true;
  }
  return [...(deps ? (["deps"] as const) : []), ...(page ? (["console"] as const) : []), ...(restart ? (["restart"] as const) : [])];
}

/** `git log --format=%h%x09%s`: a short sha and its subject, one commit a line. */
export function parseCommits(text: string, limit = COMMITS): readonly UpdateCommit[] {
  const commits: UpdateCommit[] = [];
  for (const line of text.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    commits.push({ sha: line.slice(0, tab).trim(), subject: line.slice(tab + 1).trim() });
  }
  return commits.slice(0, limit);
}

/**
 * `git rev-list --left-right --count HEAD...origin/<branch>` answers commits only on HEAD first (that is, ahead), then
 * only on the remote (behind). Read in the order git prints, never in the order the words say.
 */
export function parseCounts(text: string): { readonly ahead: number; readonly behind: number } {
  const [ahead, behind] = text.trim().split(/\s+/).map(Number);
  if (ahead === undefined || behind === undefined || Number.isNaN(ahead) || Number.isNaN(behind)) {
    throw new Error(`git rev-list --left-right --count answered ${JSON.stringify(text)}`);
  }
  return { ahead, behind };
}

/** The bullets of `## Unreleased`, each joined from the lines it wraps onto. */
export function unreleasedBullets(markdown: string): readonly string[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => UNRELEASED.test(line));
  if (start < 0) return [];
  const bullets: string[] = [];
  let current: string[] | undefined;
  for (const line of lines.slice(start + 1)) {
    if (HEADING.test(line)) break;
    const bullet = BULLET.exec(line)?.[1];
    if (bullet !== undefined) {
      if (current !== undefined) bullets.push(current.join(" "));
      current = [bullet.trim()];
      continue;
    }
    const carries = CONTINUES.exec(line)?.[1];
    // A blank line, a sub-heading or an unindented line ends the bullet it followed.
    if (carries === undefined) {
      if (current !== undefined) bullets.push(current.join(" "));
      current = undefined;
      continue;
    }
    if (current !== undefined) current.push(carries.trim());
  }
  if (current !== undefined) bullets.push(current.join(" "));
  return bullets.map((bullet) => bullet.replace(/\s+/g, " ").trim()).filter((bullet) => bullet !== "");
}

/**
 * The `## Unreleased` bullets origin has and this checkout does not: what the range would add for a person to read.
 * Read from the file itself on both sides, so a bullet that wraps keeps its whole sentence and only the Unreleased
 * section counts; a release cut in the same range shows as moved lines and adds nothing.
 */
export function addedBullets(local: string, remote: string, limit = NOTES): readonly string[] {
  const mine = new Set(unreleasedBullets(local));
  return unreleasedBullets(remote)
    .filter((bullet) => !mine.has(bullet))
    .slice(0, limit);
}

/**
 * Takes the clone-wide lock a fetch holds, so several Pivots on one clone reach origin once between them. A lock left
 * by a process that died is moved aside (a rename, so two Pivots clearing it cannot delete a live one); a lock a
 * running process holds is not waited for, since the hourly gate makes the next read do the work anyway.
 */
async function takeLock(path: string, now: number): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const handle = await open(path, "wx");
      try {
        await handle.writeFile(`${process.pid} ${now}\n`);
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
      const at = await mtimeOf(path);
      if (at !== undefined && now - at < LOCK_STALE_MS) return false;
      const aside = `${path}.${process.pid}`;
      await rename(path, aside)
        .then(() => rm(aside, { force: true }))
        .catch(() => undefined);
    }
  }
  return false;
}

/**
 * Fetches origin when this checkout's `FETCH_HEAD` is an hour old or older. That mtime is the shared clock, so a fetch
 * by hand or by another Pivot in the same checkout counts, and the clone-wide lock keeps two from fetching at once.
 * Never throws: a remote that cannot be reached leaves the refs the last fetch wrote, and the message is carried back
 * for a person to read. `gc` and maintenance are off, so a check writes nothing but its own lock.
 */
async function fetchIfDue(fetchHead: string, lockDir: string, git: Git, now: number): Promise<{ at?: number; error?: string }> {
  const at = await mtimeOf(fetchHead);
  const carried = at === undefined ? {} : { at };
  if (at !== undefined && now - at < FETCH_EVERY_MS) return carried;
  const lock = join(lockDir, LOCK_NAME);
  if (!(await takeLock(lock, now))) return carried;
  try {
    await git("-c", "gc.auto=0", "-c", "maintenance.auto=false", "fetch", "--quiet", "origin");
    const fetchedAt = await mtimeOf(fetchHead);
    return fetchedAt === undefined ? {} : { at: fetchedAt };
  } catch (error) {
    return { ...carried, error: messageOf(error) };
  } finally {
    await rm(lock, { force: true });
  }
}

// pnpm writes a byte-identical copy of the lock it installed from to node_modules/.pnpm/lock.yaml, so the two copies
// can be compared by content: identical means this tree was installed from this lock. Content and not mtime is what
// makes a rebase that rewrites the lock with the same bytes read as settled, and an install cut short before it writes
// that copy as owed. A copy that exists but cannot be read is owed too, since an install is what repairs it, and a tree
// with no lock at all is one from before the switch, with nothing to install from. The comparison assumes both files
// are the lock's one document, which holds unless the workspace names `configDependencies` (a different install engine,
// whose document pnpm writes into the checkout's lock alone); this repository names none.
async function installOwedNow(root: string): Promise<boolean> {
  const lock = await readFile(join(root, LOCK_FILE)).catch((error: NodeJS.ErrnoException) => error);
  if (!Buffer.isBuffer(lock)) return lock.code !== "ENOENT";
  const installed = await readFile(join(root, INSTALLED_LOCK)).catch(() => undefined);
  return installed === undefined || !lock.equals(installed);
}

// The page a checkout serves is built from packages/console. Either the source on disk is newer than the page (a pull
// rewrites the files it changed, whatever date the commits carry) or the newest commit touching it is, and then what
// the browser shows did not come from what is checked out.
async function buildOwedNow(root: string, git: Git): Promise<boolean> {
  const dir = join(root, CONSOLE_DIR);
  const built = await newestUnder(join(dir, "dist"));
  if (built === undefined) return true;
  const source = await newestUnder(dir, (path) => path.includes("/dist/") || path.includes("/node_modules/"));
  if (source !== undefined && source > built) return true;
  try {
    const changed = Number((await git("log", "-n", "1", "--format=%ct", "HEAD", "--", CONSOLE_DIR)).trim());
    return Number.isFinite(changed) && changed * 1000 > built;
  } catch {
    return false;
  }
}

/** The `## Unreleased` bullets the range added, read from the file on both sides; nothing when it did not change. */
async function unreleasedNotes(git: Git, remote: string): Promise<readonly string[]> {
  const [local, origin] = await Promise.all([
    git("show", "HEAD:CHANGELOG.md").catch(() => ""),
    git("show", `${remote}:CHANGELOG.md`).catch(() => ""),
  ]);
  return origin === "" ? [] : addedBullets(local, origin);
}

export interface UpdateOptions {
  /** The tree to read: a checkout, or an installed release. */
  readonly root: string;
  readonly now?: () => number;
  readonly git?: Git;
}

/**
 * Reads this tree's stand against its origin, in this order: an installed release says so and compares nothing (its
 * own comparison needs the network and `gh`, `pivot check`'s job); a checkout fetches when due, counts, lists the
 * newest commits and the `## Unreleased` bullets, classifies the paths, and compares the lock file and the page with
 * what was installed and built. Everything that goes wrong becomes a field, never a throw: a check that fails is a
 * thing a person is told, not an error a route returns.
 */
export async function readUpdateState({ root, now = Date.now, git = gitIn(root) }: UpdateOptions): Promise<UpdateState> {
  const checkedAt = now();
  const nothing = { behind: 0, ahead: 0, commits: [], notes: [], needs: [], installOwed: false, buildOwed: false, checkedAt } as const;
  if ((await mtimeOf(join(root, "pivot-release.json"))) !== undefined) return { ...nothing, kind: "release" };

  // `FETCH_HEAD` is per worktree (git writes it in the worktree's own git dir), so that is the hour's clock; the lock
  // sits in the clone's shared git dir, so two worktrees of one clone still reach origin one at a time.
  let gitPaths: { readonly fetchHead: string; readonly commonDir: string };
  try {
    const absolute = (path: string): string => (isAbsolute(path) ? path : resolve(root, path));
    const [fetchHead, commonDir] = await Promise.all([
      git("rev-parse", "--path-format=absolute", "--git-path", "FETCH_HEAD"),
      git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    ]);
    gitPaths = { fetchHead: absolute(fetchHead.trim()), commonDir: absolute(commonDir.trim()) };
  } catch (error) {
    // A checkout whose git cannot be read is still a checkout: the header says its status is unknown instead of
    // drawing nothing, which would read as a tree that is no checkout at all.
    if ((await mtimeOf(join(root, ".git"))) !== undefined) {
      return { ...nothing, kind: "checkout", problem: "git-failed", detail: messageOf(error) };
    }
    return { ...nothing, kind: "none", detail: messageOf(error) };
  }

  const [installOwed, buildOwed] = await Promise.all([installOwedNow(root), buildOwedNow(root, git)]);
  const fetched = await fetchIfDue(gitPaths.fetchHead, gitPaths.commonDir, git, checkedAt);
  const branch = await git("symbolic-ref", "--short", "-q", "HEAD")
    .then((name) => name.trim())
    .catch(() => "");
  const base = {
    kind: "checkout" as const,
    behind: 0,
    ahead: 0,
    commits: [],
    notes: [],
    needs: [],
    installOwed,
    buildOwed,
    checkedAt,
    ...(fetched.at === undefined ? {} : { fetchedAt: fetched.at }),
    ...(fetched.error === undefined ? {} : { fetchError: fetched.error }),
  };
  if (branch === "") return { ...base, problem: "detached" };
  const remote = `origin/${branch}`;
  const tracked = await git("rev-parse", "--verify", "--quiet", `refs/remotes/${remote}`)
    .then(() => true)
    .catch(() => false);
  if (!tracked) return { ...base, branch, problem: "no-upstream" };

  try {
    const [counts, subjects, changed] = await Promise.all([
      git("rev-list", "--left-right", "--count", `HEAD...${remote}`).then(parseCounts),
      git("log", "-n", String(COMMITS), "--format=%h%x09%s", `HEAD..${remote}`).then((text) => parseCommits(text)),
      // Three dots: what the update brings from the merge base, not what a local commit of ours also changed.
      git("diff", "--name-only", `HEAD...${remote}`),
    ]);
    const paths = changed.split("\n").filter((path) => path !== "");
    const notes = paths.includes("CHANGELOG.md") ? await unreleasedNotes(git, remote) : [];
    return { ...base, branch, behind: counts.behind, ahead: counts.ahead, commits: subjects, notes, needs: classifyPaths(paths) };
  } catch (error) {
    return { ...base, branch, problem: "git-failed", detail: messageOf(error) };
  }
}

export interface UpdateWatch {
  /** This tree's stand against origin, counted again at most once per `everyMs`. */
  read(): Promise<UpdateState>;
}

export interface UpdateWatchOptions extends UpdateOptions {
  /** How long one count stands. The default is `CHECK_EVERY_MS`; a test asks for 0. */
  readonly everyMs?: number;
}

/** One count for all the readers asking at once, so the console's poll and a refresh never run git twice. */
export function createUpdateWatch({ root, now = Date.now, git, everyMs = CHECK_EVERY_MS }: UpdateWatchOptions): UpdateWatch {
  let last: { readonly at: number; readonly state: UpdateState } | undefined;
  let running: Promise<UpdateState> | undefined;
  return {
    async read() {
      if (last !== undefined && now() - last.at < everyMs) return last.state;
      running ??= readUpdateState({ root, now, ...(git === undefined ? {} : { git }) }).finally(() => {
        running = undefined;
      });
      const state = await running;
      last = { at: now(), state };
      return state;
    },
  };
}
