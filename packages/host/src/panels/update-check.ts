// Whether this tree is behind the channel it follows, and what an update would need afterwards. Read-only: it fetches,
// counts and compares; it never pulls, installs, builds or restarts (update-apply.ts does that, and only when a person
// asks). The shape is Ultimate's update check, with Pivot's own layers: a free local recount, one `git fetch origin` an
// hour shared by every Pivot running from the same checkout, and the count a person reads in the console's header.
//
// A channel names the line an update follows. `main` is what a release installation ships from: a prod installation
// compares its installed release with the published ones, which is the artifact path `pivot update` deploys. `dev` is a
// development checkout's line: it compares itself with `origin/dev`. Which one applies is the installation's form
// (`pivot-release.json` present: a release) and, for a checkout, `update.channel`.

import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

/** One `git fetch origin` per checkout per hour, however many Pivots run from it. */
export const FETCH_EVERY_MS = 60 * 60_000;
/** How old a state may be before it is counted again from the local refs. A read never costs a fetch by itself. */
export const CHECK_EVERY_MS = 5 * 60_000;
/** A lock file this old belonged to a process that died holding it. */
const LOCK_STALE_MS = 10 * 60_000;
/**
 * One git command's own limit, at the boundary. A remote that accepts a connection and then says nothing must not hold
 * `/api/update` open for the life of the process, so git is killed and the read carries its refusal instead of waiting.
 */
const GIT_TIMEOUT_MS = 60_000;

/** Commits the header chip lists, and the changelog bullets beside them: what a person reads, not the whole range. */
const COMMITS = 5;
const NOTES = 5;
const GIT_MAX_BYTES = 8 * 1024 * 1024;
const LOCK_NAME = "pivot-update.lock";
const CONSOLE_DIR = "packages/console";
const MANIFEST = "pivot-release.json";
// A change here swaps the process (supervisor.ts).
const RESTART_DIRS = ["packages/core/", "packages/host/", "packages/extension-api/", "extensions/"];
// The files a root install reads, and every manifest: the lock, the workspace it resolves, and a `package.json` at any
// depth. A change to one of them needs `pnpm install` before the tree it produced matches. A lock nested inside the
// tree is not the workspace's (pnpm reads one lockfile per workspace root), so it needs no install at the root.
const DEPS_FILE = /^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml)$|(?:^|\/)package\.json$/;
const LOCK_FILE = "pnpm-lock.yaml";
const INSTALLED_LOCK = "node_modules/.pnpm/lock.yaml";

/** Which line an update follows: `main` for a release installation, `dev` for a development checkout. */
export type UpdateChannel = "main" | "dev";

/** What an update to a set of changed paths needs afterwards, in the order it is done. */
export type UpdateNeed = "deps" | "console" | "restart";

/** Why nothing could be compared with the channel. */
export type UpdateProblem = "detached" | "no-channel" | "git-failed";

/** Why an update cannot be applied from this tree now, whatever the channel says. */
export type UpdateBlock = "detached" | "other-branch" | "dirty" | "diverged" | "no-channel" | "git-failed";

/** One commit an update would bring: its short sha and subject. */
export interface UpdateCommit {
  readonly sha: string;
  readonly subject: string;
}

/**
 * One version this tree has, in the words its own files carry: `package.json`'s version for a checkout, a release tag for
 * an installation, and the commit either was built from when it records one.
 */
export interface UpdateVersion {
  /** `package.json`'s `version`, or the release tag without its `v`. */
  readonly version?: string;
  /** The full commit id the files were built from. */
  readonly commit?: string;
  /** The release tag, `vX.Y.Z`, on an installed release. */
  readonly tag?: string;
}

/**
 * The three versions a person has to tell apart: what the channel holds, what is installed or checked out here, and what
 * the running process was started from. A checkout can be current and still run older code, which is a restart, not an
 * update.
 */
export interface UpdateVersions {
  readonly newest?: UpdateVersion;
  readonly installed?: UpdateVersion;
  readonly running?: UpdateVersion & { readonly startedAt: number };
}

/** An update this process applied, and the restart it waits for. Written by update-apply.ts, read by the console. */
export interface UpdatePrepareState {
  /** `restarting` is a process older than the disk with only a restart requested: nothing was prepared by this one. */
  readonly phase: "idle" | "preparing" | "prepared" | "restarting" | "failed";
  readonly channel: UpdateChannel;
  /** The commit before and after the pull. */
  readonly from?: string;
  readonly to?: string;
  /** What the apply ran, in the order it ran it. */
  readonly did: readonly UpdateNeed[];
  readonly at: number;
  readonly error?: string;
  /** A restart a person asked for: `now` was sent to the supervisor, `after-work` waits for the running work to end. */
  readonly restart?: { readonly when: "now" | "after-work"; readonly requestedAt: number; readonly waiting?: string };
}

/**
 * What the host knows about an update. `kind` says what this tree is: a `checkout` compares itself with a channel branch,
 * a `release` is an installed release (`pivot check` and `pivot update` compare those with the published ones), `none` is
 * a tree that is neither, and `off` is the check switched off (`update.check: false`).
 */
export interface UpdateState {
  readonly kind: "checkout" | "release" | "none" | "off";
  /** The line this tree follows: `main` or `dev`. */
  readonly channel: UpdateChannel;
  readonly branch?: string;
  /** Commits on `origin/<channel>` that this checkout lacks, as of the last fetch. */
  readonly behind: number;
  /** Commits here that `origin/<channel>` lacks: with any of these an update is not a fast-forward. */
  readonly ahead: number;
  readonly commits: readonly UpdateCommit[];
  /** The added CHANGELOG bullets in the update, from any release section. */
  readonly notes: readonly string[];
  readonly needs: readonly UpdateNeed[];
  /** `pnpm-lock.yaml` is not the lock `node_modules` was installed from: `pnpm install` is owed. */
  readonly installOwed: boolean;
  /** The console page is older than the `packages/console` it is built from: a build is owed. */
  readonly buildOwed: boolean;
  readonly versions: UpdateVersions;
  /** The running process is older than the code on disk: an update is not what this needs, a restart is. */
  readonly restartNeeded: boolean;
  /** Why an apply cannot run here now; absent when it can. */
  readonly block?: UpdateBlock;
  /** When origin was last reached from this checkout; absent when it never was. */
  readonly fetchedAt?: number;
  readonly checkedAt: number;
  readonly problem?: UpdateProblem;
  /** The fetch did not reach origin: the counts are the last fetch's, not this hour's. */
  readonly fetchError?: string;
  /** Git's own last words, for the problem named. */
  readonly detail?: string;
  /** The update this process applied and waits to activate. */
  readonly prepare?: UpdatePrepareState;
}

/** The three versions of a state that has none: an off check, a tree that is neither, and a release that compares none. */
const NO_VERSIONS: UpdateVersions = {};

/** Nothing was read: `update.check` is off, and the header has nothing to draw. */
export function updateOff(): UpdateState {
  return {
    kind: "off",
    channel: "dev",
    behind: 0,
    ahead: 0,
    commits: [],
    notes: [],
    needs: [],
    installOwed: false,
    buildOwed: false,
    versions: NO_VERSIONS,
    restartNeeded: false,
    checkedAt: 0,
  };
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

/** `git` in one tree, with no terminal prompt and SSH in batch mode, so a check never waits for a person. */
export function gitIn(root: string): Git {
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

/** One JSON file's value, or undefined when it is absent or is not JSON; a caller decides what a broken file means. */
async function jsonOf(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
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
 * `git rev-list --left-right --count HEAD...origin/<channel>` answers commits only on HEAD first (that is, ahead), then
 * only on the remote (behind). Read in the order git prints, never in the order the words say.
 */
export function parseCounts(text: string): { readonly ahead: number; readonly behind: number } {
  const [ahead, behind] = text.trim().split(/\s+/).map(Number);
  if (ahead === undefined || behind === undefined || Number.isNaN(ahead) || Number.isNaN(behind)) {
    throw new Error(`git rev-list --left-right --count answered ${JSON.stringify(text)}`);
  }
  return { ahead, behind };
}

/** Added CHANGELOG bullets in a zero-context git diff, with added continuation lines joined. */
export function addedBullets(diff: string, limit = NOTES): readonly string[] {
  const bullets: string[] = [];
  let current: string[] | undefined;
  for (const line of diff.split("\n")) {
    const bullet = /^\+- (.*)$/.exec(line)?.[1];
    if (bullet !== undefined) {
      if (current !== undefined) bullets.push(current.join(" "));
      current = [bullet.trim()];
      continue;
    }
    const continuation = /^\+\s{2,}(\S.*)$/.exec(line)?.[1];
    if (current !== undefined && continuation !== undefined) {
      current.push(continuation.trim());
    } else {
      if (current !== undefined) bullets.push(current.join(" "));
      current = undefined;
    }
  }
  if (current !== undefined) bullets.push(current.join(" "));
  return bullets.filter((bullet) => bullet !== "").slice(0, limit);
}

/** A fetch and an apply share one writer per clone. */
export interface UpdateLock {
  readonly taken: boolean;
  refresh(now?: number): Promise<void>;
  release(): Promise<void>;
}

// Publish a nonempty directory by rename. A second rename cannot replace it until the exact lease inside
// is removed. Renewal renames that lease, so an expiry racing the heartbeat can only unlink the old name.
async function removeLease(path: string, lease: string): Promise<void> {
  await unlink(join(path, lease));
  await rmdir(path).catch(() => undefined); // A new nonempty directory may already have replaced the empty one.
}

async function reclaimExpired(path: string, now: number): Promise<void> {
  const current = await stat(path).catch(() => undefined);
  if (!current) return;
  if (current.isFile()) {
    // Earlier releases wrote a regular file. unlink cannot remove a new directory.
    if (now - current.mtimeMs >= LOCK_STALE_MS) await unlink(path);
    return;
  }
  const [lease] = await readdir(path);
  if (lease === undefined) return;
  const stamp = /^(\d+)-[a-f0-9-]+$/.exec(lease)?.[1];
  if (stamp !== undefined && now - Number(stamp) >= LOCK_STALE_MS) await removeLease(path, lease);
}

/** Try once to become the clone’s writer, reclaiming an expired lease if present. */
export async function takeUpdateLock(path: string, now: number): Promise<UpdateLock> {
  let lease = `${now}-${randomUUID()}`;
  const staging = `${path}.${lease}`;
  try {
    await reclaimExpired(path, now);
    await mkdir(staging);
    await writeFile(join(staging, lease), "");
    await rename(staging, path);
  } catch {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    return { taken: false, async refresh() {}, async release() {} };
  }
  // A final release waits for an in-flight heartbeat to publish its new name.
  let pending = Promise.resolve();
  return {
    taken: true,
    refresh(at = Date.now()) {
      pending = pending.then(async () => {
        const next = `${at}-${randomUUID()}`;
        await rename(join(path, lease), join(path, next));
        lease = next;
      }).catch(() => undefined);
      return pending;
    },
    release() {
      pending = pending.then(() => removeLease(path, lease)).catch(() => undefined);
      return pending;
    },
  };
}

/** Where the clone-wide lock sits: the clone's shared git dir, so two worktrees of one clone still write one at a time. */
export const updateLockPath = (commonDir: string): string => join(commonDir, LOCK_NAME);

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
  const lock = await takeUpdateLock(updateLockPath(lockDir), now);
  if (!lock.taken) return carried;
  try {
    await fetchOrigin(git);
    const fetchedAt = await mtimeOf(fetchHead);
    return fetchedAt === undefined ? {} : { at: fetchedAt };
  } catch (error) {
    return { ...carried, error: messageOf(error) };
  } finally {
    await lock.release();
  }
}

/** Reach origin once, whatever the hour: what an apply does before it counts again. Writes no lock of its own. */
export function fetchOrigin(git: Git): Promise<void> {
  return git("-c", "gc.auto=0", "-c", "maintenance.auto=false", "fetch", "--quiet", "origin").then(() => undefined);
}

// pnpm writes a byte-identical copy of the lock it installed from to node_modules/.pnpm/lock.yaml, so the two copies
// can be compared by content: identical means this tree was installed from this lock. Content and not mtime is what
// makes a rebase that rewrites the lock with the same bytes read as settled, and an install cut short before it writes
// that copy as owed. A copy that exists but cannot be read is owed too, since an install is what repairs it, and a tree
// with no lock at all is one from before the switch, with nothing to install from. The comparison assumes both files
// are the lock's one document, which holds unless the workspace names `configDependencies` (a different install engine,
// whose document pnpm writes into the checkout's lock alone); this repository names none.
/** Whether `node_modules` was not installed from the lock on disk: what an apply runs `pnpm install` for. */
export async function installOwedNow(root: string): Promise<boolean> {
  const lock = await readFile(join(root, LOCK_FILE)).catch((error: NodeJS.ErrnoException) => error);
  if (!Buffer.isBuffer(lock)) return lock.code !== "ENOENT";
  const installed = await readFile(join(root, INSTALLED_LOCK)).catch(() => undefined);
  return installed === undefined || !lock.equals(installed);
}

// The page a checkout serves is built from packages/console. Either the source on disk is newer than the page (a pull
// rewrites the files it changed, whatever date the commits carry) or the newest commit touching it is, and then what
// the browser shows did not come from what is checked out.
/** Whether the page on disk is older than the `packages/console` it is built from: what an apply builds. */
export async function buildOwedNow(root: string, git: Git): Promise<boolean> {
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

/** Notes come from the same merge-base range as the update's changed paths. */
async function changelogNotes(git: Git, remote: string): Promise<readonly string[]> {
  return addedBullets(await git("diff", "--no-ext-diff", "--unified=0", `HEAD...${remote}`, "--", "CHANGELOG.md"));
}

/** Whether this tree is an installed release at all: the manifest's presence is what says so, readable or not. */
async function releasePresent(root: string): Promise<boolean> {
  try {
    const entry = await stat(join(root, MANIFEST));
    return entry.isFile();
  } catch {
    return false;
  }
}

/** The release an installation was made from (`pivot-release.json`), or undefined where there is none to read. */
export async function installedRelease(root: string): Promise<UpdateVersion | undefined> {
  const value = (await jsonOf(join(root, MANIFEST))) as { tag?: unknown; commit?: unknown } | undefined;
  if (value === undefined || typeof value.tag !== "string" || !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value.tag)) return undefined;
  return { version: value.tag.slice(1), tag: value.tag, ...(typeof value.commit === "string" ? { commit: value.commit } : {}) };
}

/**
 * What this process runs, recorded once at boot: a release installation's manifest, or the commit and the
 * `package.json` version of the checkout it was started from. A later pull moves the files, never this record, which is
 * how a checkout that is current and a process that runs older code can be told apart.
 */
export async function runningVersion(root: string, git: Git = gitIn(root), now: number = Date.now()): Promise<UpdateVersion & { readonly startedAt: number }> {
  if (await releasePresent(root)) return { ...(await installedRelease(root)), startedAt: now };
  const version = await jsonOf(join(root, "package.json")).then((value) => (value as { version?: unknown } | undefined)?.version);
  const commit = await git("rev-parse", "HEAD")
    .then((text) => text.trim())
    .catch(() => undefined);
  return {
    ...(typeof version === "string" ? { version } : {}),
    ...(commit === undefined || commit === "" ? {} : { commit }),
    startedAt: now,
  };
}

/** `package.json`'s version in one commit's tree; absent when that tree has no manifest or git cannot read it. */
async function versionAt(git: Git, ref: string): Promise<string | undefined> {
  const value = (await git("show", `${ref}:package.json`).then(
    (text) => {
      try {
        return JSON.parse(text) as { version?: unknown };
      } catch {
        return undefined;
      }
    },
    () => undefined,
  )) as { version?: unknown } | undefined;
  return typeof value?.version === "string" ? value.version : undefined;
}

/** Which channel a tree follows: a release installation ships from `main`, a checkout follows its configured channel. */
export function channelOf(kind: UpdateState["kind"], configured: "auto" | UpdateChannel = "auto"): UpdateChannel {
  if (configured !== "auto") return configured;
  return kind === "release" ? "main" : "dev";
}

interface UpdateOptions {
  /** The tree to read: a checkout, or an installed release. */
  readonly root: string;
  readonly now?: () => number;
  readonly git?: Git;
  /** The channel to follow; `auto` (the default) is `main` for an installation and `dev` for a checkout. */
  readonly channel?: "auto" | UpdateChannel;
  /** What this process runs (main.ts records it at boot), so the read can say a restart is what is needed. */
  readonly running?: UpdateVersion & { readonly startedAt: number };
  /** The newest published release, for a release installation's `main` channel. Absent: nothing is compared with it. */
  readonly newest?: () => Promise<UpdateVersion | undefined>;
}

/**
 * Reads this tree's stand against its channel, in this order: an installed release says so and compares itself with the
 * newest published release when the caller offers one; a checkout fetches when due, counts, lists the newest commits and
 * added CHANGELOG bullets, classifies the paths, compares the lock file and the page with what was installed and built,
 * and names what would stop an apply (another branch, local changes, commits of its own). Everything that goes wrong
 * becomes a field, never a throw: a check that fails is a thing a person is told, not an error a route returns.
 */
export async function readUpdateState({ root, now = Date.now, git = gitIn(root), channel = "auto", running, newest }: UpdateOptions): Promise<UpdateState> {
  const checkedAt = now();
  const nothing = { behind: 0, ahead: 0, commits: [], notes: [], needs: [], installOwed: false, buildOwed: false, checkedAt } as const;
  if (await releasePresent(root)) {
    const release = await installedRelease(root);
    const remote = await newest?.().catch(() => undefined);
    const runningRelease = running?.commit ?? running?.tag;
    const installedHere = release?.commit ?? release?.tag;
    return {
      ...nothing,
      kind: "release",
      channel: channelOf("release", channel),
      versions: { ...(release === undefined ? {} : { installed: release }), ...(running === undefined ? {} : { running }), ...(remote === undefined ? {} : { newest: remote }) },
      restartNeeded: runningRelease !== undefined && installedHere !== undefined && runningRelease !== installedHere,
    };
  }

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
      return { ...nothing, kind: "checkout", channel: channelOf("checkout", channel), versions: { ...(running === undefined ? {} : { running }) }, restartNeeded: false, problem: "git-failed", detail: messageOf(error) };
    }
    return { ...nothing, kind: "none", channel: channelOf("none", channel), versions: NO_VERSIONS, restartNeeded: false, detail: messageOf(error) };
  }

  const followed = channelOf("checkout", channel);
  const [installOwed, buildOwed] = await Promise.all([installOwedNow(root), buildOwedNow(root, git)]);
  const fetched = await fetchIfDue(gitPaths.fetchHead, gitPaths.commonDir, git, checkedAt);
  const branch = await git("symbolic-ref", "--short", "-q", "HEAD")
    .then((name) => name.trim())
    .catch(() => "");
  const head = await git("rev-parse", "HEAD")
    .then((text) => text.trim())
    .catch(() => "");
  const localVersion = head === "" ? undefined : await versionAt(git, "HEAD");
  const local: UpdateVersion | undefined = head === "" ? undefined : { ...(localVersion === undefined ? {} : { version: localVersion }), commit: head };
  const restartNeeded = running?.commit !== undefined && head !== "" && running.commit !== head;
  const base = {
    kind: "checkout" as const,
    channel: followed,
    behind: 0,
    ahead: 0,
    commits: [],
    notes: [],
    needs: [],
    installOwed,
    buildOwed,
    versions: { ...(local === undefined ? {} : { installed: local }), ...(running === undefined ? {} : { running }) } as UpdateVersions,
    restartNeeded,
    checkedAt,
    ...(fetched.at === undefined ? {} : { fetchedAt: fetched.at }),
    ...(fetched.error === undefined ? {} : { fetchError: fetched.error }),
  };
  if (branch === "") return { ...base, problem: "detached", block: "detached" };
  const remote = `origin/${followed}`;
  const remoteHead = await git("rev-parse", "--verify", "--quiet", `refs/remotes/${remote}`)
    .then((text) => text.trim())
    .catch(() => "");
  if (remoteHead === "") return { ...base, branch, problem: "no-channel", block: "no-channel" };

  // The block is about this tree, not about the count: another branch, local changes and commits of its own each stop a
  // fast-forward from being what a person asked for. The count is read anyway, so the popover can say what is coming.
  const dirty = await git("status", "--porcelain")
    .then((text) => text.trim() !== "")
    .catch(() => false);
  const blocked = (ahead: number): UpdateBlock | undefined =>
    branch !== followed ? "other-branch" : dirty ? "dirty" : ahead > 0 ? "diverged" : undefined;

  try {
    const [counts, subjects, changed, remoteVersion] = await Promise.all([
      git("rev-list", "--left-right", "--count", `HEAD...${remote}`).then(parseCounts),
      git("log", "-n", String(COMMITS), "--format=%h%x09%s", `HEAD..${remote}`).then((text) => parseCommits(text)),
      // Three dots: what the update brings from the merge base, not what a local commit of ours also changed.
      git("diff", "--name-only", `HEAD...${remote}`),
      versionAt(git, remote),
    ]);
    const paths = changed.split("\n").filter((path) => path !== "");
    const notes = paths.includes("CHANGELOG.md") ? await changelogNotes(git, remote) : [];
    const block = blocked(counts.ahead);
    return {
      ...base,
      branch,
      behind: counts.behind,
      ahead: counts.ahead,
      commits: subjects,
      notes,
      needs: classifyPaths(paths),
      versions: { ...base.versions, newest: { ...(remoteVersion === undefined ? {} : { version: remoteVersion }), commit: remoteHead } },
      ...(block === undefined ? {} : { block }),
    };
  } catch (error) {
    return { ...base, branch, block: "git-failed", problem: "git-failed", detail: messageOf(error) };
  }
}

/** This tree's stand against its channel, counted at most once per interval for every reader asking. */
export interface UpdateWatch {
  /** This tree's stand against its channel, counted again at most once per `everyMs`. */
  read(): Promise<UpdateState>;
  /** Drop the standing count, so the next read runs git: what an apply does once the tree has moved. */
  forget(): void;
}

/** How often one count stands, and the tree and clock the watch reads it with. */
export interface UpdateWatchOptions extends UpdateOptions {
  /** How long one count stands. The default is `CHECK_EVERY_MS`; a test asks for 0. */
  readonly everyMs?: number;
}

/**
 * One count for all the readers asking at once, so the console's poll and a refresh never run git twice. A read after a
 * pull clears the standing count (`forget`), so a person who just applied an update is not shown the old one for five
 * more minutes.
 */
export function createUpdateWatch({ root, now = Date.now, git, everyMs = CHECK_EVERY_MS, ...rest }: UpdateWatchOptions): UpdateWatch {
  let last: { readonly at: number; readonly state: UpdateState } | undefined;
  let running: Promise<UpdateState> | undefined;
  return {
    async read() {
      if (last !== undefined && now() - last.at < everyMs) return last.state;
      running ??= readUpdateState({ root, now, ...(git === undefined ? {} : { git }), ...rest }).finally(() => {
        running = undefined;
      });
      const state = await running;
      last = { at: now(), state };
      return state;
    },
    forget() {
      last = undefined;
    },
  };
}
