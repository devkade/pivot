import { execFile } from "node:child_process";
import { copyFile, link, mkdir, rename, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// The console page is four files with fixed names (server/assets.ts) that the host reads from `packages/console/dist/`
// on every request. The gate builds a change into a directory of its own, checks it whole, and only after every other
// check has passed puts the four files into `dist/`, each by a write beside it and a rename onto it: the host reads
// either the old file or the new one, never half of one, and a change that fails the gate never touches `dist/`.
// (A reader can still pair a new `index.html` with the old `app.js` for the instant between two renames; the host sends
// `no-cache`, so the tab's next load revalidates and settles on one build. A failure between the renames is undone.)

export const PAGE_FILES = ["app.js", "app.css", "diagram.js", "push.js", "manifest.webmanifest", "index.html"] as const;

interface StagedPage {
  readonly ok: boolean;
  /** The directory the page was built into; absent when the build did not start. */
  readonly dir?: string;
  readonly output: string;
}

let builds = 0;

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
    const size = await stat(join(dir, name)).then((s) => (s.isFile() ? s.size : 0), () => 0);
    if (size === 0) return name;
  }
  return undefined;
}

/**
 * Build the page into a fresh directory next to `dist/` (a dot name, which the watcher ignores) and check it whole.
 * The directory is left in place for `publishPage` or `discardPage`.
 */
export async function stagePage(repo: string): Promise<StagedPage> {
  const dir = join(repo, "packages/console", `.dist-next-${process.pid}-${++builds}`);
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
  return { ok: true, dir, output: built.output };
}

function unlessMissing(error: NodeJS.ErrnoException): void {
  if (error.code !== "ENOENT") throw error;
}

/** The file operations a publish makes; a test passes ones that fail where it says. */
export interface PageFs {
  copyFile(from: string, to: string): Promise<void>;
  link(from: string, to: string): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options: { recursive?: boolean; force: true }): Promise<void>;
}

const nodeFs: PageFs = { copyFile, link, mkdir, rename, rm };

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
export async function publishPage(stagedDir: string, liveDir: string, fs: PageFs = nodeFs): Promise<void> {
  const live = (name: string): string => join(liveDir, name);
  const beside = (name: string): string => join(liveDir, `.${name}.${process.pid}.tmp`);
  const kept = (name: string): string => join(liveDir, `.${name}.${process.pid}.old`);
  const replaced: string[] = [];
  const made = new Set<string>();
  try {
    await fs.mkdir(liveDir, { recursive: true });
    for (const name of PAGE_FILES) await fs.copyFile(join(stagedDir, name), beside(name));
    for (const name of PAGE_FILES) await settleBackup(fs, kept(name), live(name));
    for (const name of PAGE_FILES) {
      // A hard link keeps the file about to be replaced under a second name, with no copy; absent on a first publish.
      await fs.link(live(name), kept(name)).catch(unlessMissing);
      made.add(name);
      await fs.rename(beside(name), live(name));
      replaced.push(name);
    }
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
      ...PAGE_FILES.flatMap((name) => [fs.rm(beside(name), { force: true }), ...(made.has(name) && !unrestoredBackups.has(kept(name)) ? [fs.rm(kept(name), { force: true })] : [])]),
      fs.rm(stagedDir, { recursive: true, force: true }),
    ]);
  }
}

export const discardPage = (stagedDir: string): Promise<void> => rm(stagedDir, { recursive: true, force: true });

/** What the first start needs: build and publish at once, with no later check to wait for. */
export async function buildPage(repo: string): Promise<{ ok: boolean; output: string }> {
  const staged = await stagePage(repo);
  if (!staged.ok || staged.dir === undefined) return staged;
  await publishPage(staged.dir, join(repo, "packages/console/dist"));
  return staged;
}
