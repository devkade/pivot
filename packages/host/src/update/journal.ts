// Track ownership of isolated checkout updates across a delayed restart.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { takeUpdateLock, updateLockPath, type Git } from "../panels/update-check.ts";

/** Each supervisor advertises only its own PID in the worktree-specific Git directory. */
export async function registerWatcher(git: Git): Promise<() => Promise<void>> {
  const dir = (await git("rev-parse", "--absolute-git-dir")).trim();
  await writeFile(join(dir, `pivot-watcher-${process.pid}`), "", { flag: "a" });
  return async () => {
    for (const name of await readdir(dir)) {
      const pid = Number(/^pivot-watcher-(\d+)$/.exec(name)?.[1]);
      if (!pid || pid === process.pid) continue;
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") continue;
        throw error;
      }
      throw new Error("another supervisor watches this checkout");
    }
  };
}

/** The checkout lease covers writes, never the wait for a person's restart. */
export async function withLease<T>(git: Git, now: () => number, work: (check: () => Promise<void>) => Promise<T>): Promise<T> {
  const common = (await git("rev-parse", "--path-format=absolute", "--git-common-dir")).trim();
  const lock = await takeUpdateLock(updateLockPath(common), now());
  if (!lock.taken) throw new Error("다른 Pivot이 같은 checkout을 만지고 있습니다. 잠시 뒤 다시 시도하세요");
  const beat = setInterval(() => void lock.refresh(now()), 30_000).unref();
  try {
    return await work(lock.assertOwner);
  } finally {
    clearInterval(beat);
    await lock.release();
  }
}

/** Reject links at each directory boundary below the instance root. */
export async function directory(path: string): Promise<string> {
  if (!(await lstat(path)).isDirectory()) throw new Error(`invalid update directory: ${path}`);
  return path;
}

/** Read a journal file only when it has no aliases. */
export async function regular(path: string): Promise<string> {
  const file = await lstat(path);
  if (!file.isFile() || file.nlink !== 1) throw new Error(`invalid update record: ${path}`);
  return readFile(path, "utf8");
}

/** Keep the instance cache beside its update marker, outside the watched tree. */
export async function stageRoot(hold: string): Promise<string> {
  const path = `${hold}.stage`;
  await mkdir(path, { recursive: true, mode: 0o700 });
  return directory(path);
}

/** The counter survives cancellation. Only an id generated here can name an inactive checkout. */
export async function begin(root: string): Promise<string> {
  const owner = join(root, "owner");
  const previous = await regular(owner).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return "0";
  });
  const next = Number(previous.split("-")[0]) + 1;
  if (!Number.isSafeInteger(next) || next < 1) throw new Error("invalid update owner");
  const id = `${next}-${randomUUID()}`;
  const temp = join(root, `${id}.tmp`);
  await writeFile(temp, id, { flag: "wx" });
  await rename(temp, owner);
  await mkdir(join(root, id));
  return id;
}

/** Resolve only the current work id, never a path from a record. */
export async function owned(root: string, id: string): Promise<string> {
  await directory(root);
  if (!/^\d+-[a-f0-9-]{36}$/.test(id) || (await regular(join(root, "owner"))) !== id) throw new Error("update owner changed");
  return directory(join(root, id));
}

/** Remove only the inactive checkout belonging to this attempt. */
export async function discard(root: string, id: string): Promise<void> {
  await directory(root);
  if (/^\d+-[a-f0-9-]{36}$/.test(id)) await rm(join(root, id), { force: true, recursive: true });
}
