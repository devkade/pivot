import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync, lstatSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** Shared modules bundled into the Console and loaded by Core. */
export const SHARED_WEB_SOURCE = "packages/a2ui/src";
/** The package exports determine which shared modules Vite resolves. */
export const SHARED_WEB_MANIFEST = "packages/a2ui/package.json";

/** Shared inputs require both a page rebuild and a new host. */
export function sharedWebInput(path: string): boolean {
  return path.startsWith(`${SHARED_WEB_SOURCE}/`) || path === SHARED_WEB_MANIFEST;
}

/** Web sources affect the page even when no server module changed. */
export async function webInputs(root: string): Promise<string[]> {
  const entries = await readdir(join(root, "extensions"), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    unlessMissing(error);
    return [];
  });
  return [SHARED_WEB_SOURCE, ...entries.filter(entry => entry.isDirectory()).map(entry => `extensions/${entry.name}/web`).sort()];
}

/** Track Console inputs by inode when a recursive watch can miss in-place saves. */
export function directWebWatches(root: string, changed: (path: string) => void, onError: (path: string, error: unknown) => void) {
  const inputs = new Map<string, { watcher: FSWatcher; inode: number; modified: number }>();
  function consoleInput(path: string): boolean {
    const file = join(root, path);
    const previous = inputs.get(path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (previous && stat?.ino === previous.inode) {
      if (previous.modified === stat.mtimeMs) return false;
      previous.modified = stat.mtimeMs;
      return true;
    }
    previous?.watcher.close();
    inputs.delete(path);
    if (stat?.isFile()) {
      const watcher = watch(file, () => changed(path));
      inputs.set(path, { watcher, inode: stat.ino, modified: stat.mtimeMs });
      watcher.on("error", () => {
        if (inputs.get(path)?.watcher === watcher) inputs.delete(path);
        watcher.close();
      });
    }
    return true;
  }

  function observe(path: string): boolean {
    if (sharedWebInput(path) || /^packages\/console\/(src\/|public\/|index\.html$|vite\.config\.ts$)/.test(path) || /^extensions\/[^/]+\/web\//.test(path)) {
      try {
        return consoleInput(path);
      } catch (error) {
        onError(path, error);
      }
    }
    return true;
  }

  async function seed() {
    const web = await webInputs(root);
    for (const dir of ["packages/console/src", "packages/console/public", ...web]) {
      if (existsSync(join(root, dir))) for (const name of readdirSync(join(root, dir), { recursive: true })) observe(`${dir}/${name}`);
    }
    for (const path of ["packages/console/index.html", "packages/console/vite.config.ts", SHARED_WEB_MANIFEST]) observe(path);
  }

  return { observe, seed, close() { for (const input of inputs.values()) input.watcher.close(); } };
}

/** Atomic pointer to the supervised build. Fixed names remain for older hosts and packaging. */
export const ACTIVE_PAGE = ".active-page";

/** The range of read and write contracts the page can use. Pre-versioned pages speak v1. */
export function pageApi(html: string): readonly [number, number] {
  if (!html.includes('name="pivot-api"')) return [1, 1];
  const match = /<meta name="pivot-api" content="(\d+)-(\d+)"/.exec(html);
  const min = Number(match?.[1]);
  const max = Number(match?.[2]);
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || min > max) throw new Error("invalid Console API range");
  return [min, max];
}

export const PAGE_FILES = ["app.js", "app.css", "diagram.js", "push.js", "manifest.webmanifest", "index.html"] as const;

interface StagedPage {
  readonly ok: boolean;
  /** The directory the page was built into; absent when the build did not start. */
  readonly dir?: string;
  readonly output: string;
}

/** SHA-256 of a build input, artifact or handoff record. */
export const digest = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

/** Require exactly the advertised, nonempty regular files before recording their contents. */
export async function pageHashes(dir: string): Promise<Record<string, string>> {
  if (!(await lstat(dir)).isDirectory()) throw new Error("invalid page directory");
  if ((await readdir(dir)).length !== PAGE_FILES.length) throw new Error("unexpected page files");
  return assetHashes(dir);
}

async function assetHashes(dir: string): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all(PAGE_FILES.map(async (name) => {
    const path = join(dir, name);
    const file = await lstat(path);
    if (!file.isFile() || file.nlink !== 1 || !file.size) throw new Error(`invalid page file ${name}`);
    return [name, digest(await readFile(path))];
  })));
}

/**
 * Vite's entry point, resolved from the console package's own manifest: npm hoists the devDependency to the
 * repository's `node_modules` and pnpm links it beside the package that declares it, and the manifest resolves to
 * whichever of the two holds it. The `bin/` script is not an exported subpath, so the package is resolved by its
 * `package.json` first.
 */
export function viteBin(repo: string): string {
  const consoleRequire = createRequire(join(repo, "packages/console/package.json"));
  return join(dirname(consoleRequire.resolve("vite/package.json")), "bin/vite.js");
}

function vite(repo: string, args: readonly string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    let bin: string;
    try {
      bin = viteBin(repo);
    } catch (error) {
      // Dependencies that were never installed: the gate reports it as a build that wrote no page, not as a crash.
      resolve({ ok: false, output: `vite is not installed for packages/console: ${error instanceof Error ? error.message : String(error)}\n` });
      return;
    }
    // The staged build checks this publisher's advertised files before an older supervisor can drop a new chunk.
    execFile(process.execPath, [bin, "build", join(repo, "packages/console"), ...args], { cwd: repo, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PIVOT_CONSOLE_PUBLISH_FILES: PAGE_FILES.join(",") } }, (error, stdout, stderr) =>
      resolve({ ok: error === null, output: `${stdout}${stderr}` }),
    );
  });
}

/** The first page file missing or empty; undefined when the complete page and its lazy renderer are present. */
export async function firstMissing(dir: string): Promise<string | undefined> {
  for (const name of PAGE_FILES) {
    const size = await lstat(join(dir, name)).then((s) => (s.isFile() && s.nlink === 1 ? s.size : 0), () => 0);
    if (size === 0) return name;
  }
  return undefined;
}

/**
 * Build the page into a fresh directory next to `dist/` (a dot name, which the watcher ignores) and check it whole.
 * The directory is left in place for `publishPage` or `discardPage`.
 */
export async function stagePage(repo: string): Promise<StagedPage> {
  const dir = await mkdtemp(join(repo, "packages/console/.dist-next-"));
  const built = await vite(repo, ["--outDir", dir, "--emptyOutDir"]);
  if (!built.ok) {
    await rm(dir, { recursive: true, force: true });
    return { ok: false, output: built.output };
  }
  const missing = await firstMissing(dir);
  if (missing !== undefined) {
    await rm(dir, { recursive: true, force: true });
    return { ok: false, output: `${built.output}the build did not write ${missing} (missing or empty)` };
  }
  try {
    await pageHashes(dir);
    return { ok: true, dir, output: built.output };
  } catch (error) {
    await discardPage(dir);
    return { ok: false, output: String(error) };
  }
}

function unlessMissing(error: NodeJS.ErrnoException): void {
  if (error.code !== "ENOENT") throw error;
}

const pageId = (proof: Record<string, string>) => digest(JSON.stringify(PAGE_FILES.map((name) => proof[name])));

/** Reuse a publication only when its pointer, fixed files and immutable archive agree. */
export async function matchesPage(live: string, proof: Record<string, string>): Promise<boolean> {
  const id = pageId(proof);
  try {
    const pointer = join(live, ACTIVE_PAGE);
    if (!(await lstat(live)).isDirectory() || !(await lstat(pointer)).isFile() || await readFile(pointer, "utf8") !== id) return false;
    const [current, archive] = await Promise.all([assetHashes(live), pageHashes(join(live, `.page-${id}`))]);
    return PAGE_FILES.every((name) => current[name] === proof[name] && archive[name] === proof[name]);
  } catch {
    // A missing or damaged publication must take the checked publish path.
    return false;
  }
}

async function archivePage(live: string, source: (name: string) => string, proof: Record<string, string>): Promise<string> {
  const id = pageId(proof);
  const archive = join(live, `.page-${id}`);
  const temp = await mkdtemp(join(live, ".archive-"));
  try {
    for (const name of PAGE_FILES) await copyFile(source(name), join(temp, name));
    await rename(temp, archive).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
    });
    const hashes = await pageHashes(archive);
    if (PAGE_FILES.some((name) => hashes[name] !== proof[name])) throw new Error("Console archive changed");
    return id;
  } finally {
    await discardPage(temp);
  }
}

/** The file operations a publish makes; a test passes ones that fail where it says. */
export interface PageFs {
  copyFile(from: string, to: string): Promise<void>;
  link(from: string, to: string): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options: { recursive?: boolean; force: true }): Promise<void>;
}

const nodeFs: PageFs = { copyFile: (from, to) => copyFile(from, to, constants.COPYFILE_EXCL), link, mkdir, rename, rm };

// Backups (`.old` paths) a rollback in this process could not put back: each is the one copy of its file in the last
// whole page. Only these are put back by the next call; a `.old` file a successful publish failed to remove is not,
// since the live file is already that page. Backup names carry the process id, so no other process holds one.
const unrestoredBackups = new Set<string>();

/** Clear an earlier call's backup of `liveFile`: put it back if a failed rollback left it, then remove its name. */
async function settleBackup(fs: PageFs, backup: string, liveFile: string): Promise<void> {
  if (unrestoredBackups.has(backup)) {
    await fs.rename(backup, liveFile).catch(unlessMissing);
    unrestoredBackups.delete(backup);
  }
  // Renaming a name onto another link of the same file leaves both names, so the backup name is cleared either way:
  // after a restore, or when a failed swap could not remove a backup that still links the live file.
  await fs.rm(backup, { force: true });
}

/**
 * Put the staged page's files into `liveDir`, each by rename, the entry page last, then remove the staging directory.
 * All three are copied beside their targets before the first rename, so the copy that can fail (a full disk, a bad
 * file) fails while nothing live has changed; a rename that still fails puts back the files already replaced, so the
 * live page is one build unless that restore itself fails. A backup an earlier rollback in this process could not put
 * back is that page's last whole copy: it is put back first. Any other backup left by an earlier call is removed.
 */
export async function publishPage(stagedDir: string, liveDir: string, fs: PageFs = nodeFs, proof?: Record<string, string>, check?: () => Promise<void>): Promise<void> {
  const live = (name: string): string => join(liveDir, name);
  const beside = (name: string): string => join(liveDir, `.${name}.${process.pid}.tmp`);
  const kept = (name: string): string => join(liveDir, `.${name}.${process.pid}.old`);
  const replaced: string[] = [];
  const made = new Set<string>();
  try {
    await fs.mkdir(liveDir, { recursive: true });
    for (const name of PAGE_FILES) await fs.copyFile(join(stagedDir, name), beside(name));
    if (proof) {
      for (const name of PAGE_FILES) {
        if (digest(await readFile(beside(name))) !== proof[name]) throw new Error(`page changed before publication: ${name}`);
      }
    }
    if (proof) {
      const id = await archivePage(liveDir, beside, proof);
      await writeFile(beside(ACTIVE_PAGE), id, { flag: "wx" });
    }
    await check?.();
    for (const name of PAGE_FILES) await settleBackup(fs, kept(name), live(name));
    for (const name of PAGE_FILES) {
      // A hard link keeps the file about to be replaced under a second name, with no copy; absent on a first publish.
      await fs.link(live(name), kept(name)).catch(unlessMissing);
      made.add(name);
      await fs.rename(beside(name), live(name));
      replaced.push(name);
    }
    if (proof) await fs.rename(beside(ACTIVE_PAGE), live(ACTIVE_PAGE));
  } catch (error) {
    // Best effort: a restore that fails must not hide the failure that started it, nor stop the files after it.
    for (const name of replaced.reverse()) {
      try {
        await fs.rename(kept(name), live(name));
      } catch (restore) {
        if ((restore as NodeJS.ErrnoException).code === "ENOENT") await fs.rm(live(name), { force: true }).catch(() => undefined); // there was no prior file
        else unrestoredBackups.add(kept(name));
      }
    }
    throw error;
  } finally {
    // A file that could not be put back keeps its `.old` name, the one copy of the page that was live.
    await Promise.allSettled([
      ...(proof ? [fs.rm(beside(ACTIVE_PAGE), { force: true })] : []),
      ...PAGE_FILES.flatMap((name) => [fs.rm(beside(name), { force: true }), ...(made.has(name) && !unrestoredBackups.has(kept(name)) ? [fs.rm(kept(name), { force: true })] : [])]),
      fs.rm(stagedDir, { recursive: true, force: true }),
    ]);
  }
}

export const discardPage = (stagedDir: string): Promise<void> => rm(stagedDir, { recursive: true, force: true });
