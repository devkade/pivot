import { execFile } from "node:child_process";
import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

// The console page is three files with fixed names (server/assets.ts) that the host reads from `packages/console/dist/`
// on every request. The gate builds a change into a directory of its own, checks it whole, and only after every other
// check has passed puts the three files into `dist/`, each by a write beside it and a rename onto it: the host reads
// either the old file or the new one, never half of one, and a change that fails the gate never touches `dist/`.
// (A reader can still pair a new `index.html` with the old `app.js` for the instant between two renames; the host sends
// `no-cache`, so the tab's next load revalidates and settles on one build.)

export const PAGE_FILES = ["app.js", "app.css", "index.html"] as const;

export interface StagedPage {
  readonly ok: boolean;
  /** The directory the page was built into; absent when the build did not start. */
  readonly dir?: string;
  readonly output: string;
}

let builds = 0;

function vite(repo: string, args: readonly string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [join(repo, "node_modules/vite/bin/vite.js"), "build", join(repo, "packages/console"), ...args], { cwd: repo, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ ok: error === null, output: `${stdout}${stderr}` }),
    );
  });
}

/** The first of the three page files that is missing or empty in the directory; undefined when it holds all three. */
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

/** Put the staged page's files into `liveDir`, each by rename, the entry page last, then remove the staging directory. */
export async function publishPage(stagedDir: string, liveDir: string): Promise<void> {
  await mkdir(liveDir, { recursive: true });
  try {
    for (const name of PAGE_FILES) {
      const beside = join(liveDir, `.${name}.${process.pid}.tmp`);
      try {
        await copyFile(join(stagedDir, name), beside);
        await rename(beside, join(liveDir, name));
      } catch (error) {
        await rm(beside, { force: true });
        throw error;
      }
    }
  } finally {
    await rm(stagedDir, { recursive: true, force: true });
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
