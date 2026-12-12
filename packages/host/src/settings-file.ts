// The host's panels share one queue, and all Pivot writers take the same filesystem guard before editing settings.
//
// A write is checked before the file is touched: the new text goes to a copy beside it, the caller checks that copy,
// the previous file (if any) is backed up, and the finished copy is published atomically.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, mkdir, open, readFile, realpath, rename, rm, rmdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { stateDirOf } from "./paths.ts";

type SettingsRoot = Record<string, unknown>;

// The caller's check refused the written copy. `message` names the settings file, never the copy.
export class SettingsRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsRefused";
  }
}

export interface SettingsSnapshot {
  readonly target: string;
  readonly text: string;
}

export async function readSettingsSnapshot(path: string): Promise<SettingsSnapshot> {
  const target = await realpath(path);
  return { target, text: await readFile(target, "utf8") };
}

export interface SettingsFile {
  readonly path: string;
  read(): Promise<SettingsRoot>;
  /** `read` plus the text and target it read, to hand back to `replace` as `expected`. */
  readSnapshot(): Promise<{ readonly root: SettingsRoot; readonly snapshot: SettingsSnapshot }>;
  // Queues edits in this writer and refuses if another process is editing the same target.
  exclusive<T>(edit: () => Promise<T>): Promise<T>;
  // Stage and check `root`, then publish it. Call inside `exclusive`.
  // `ready` runs before the backup and the publish; `expected` is what the caller read, so a file an editor changed
  // meanwhile is refused instead of replaced (the guard holds Pivot's writers, not an editor's).
  // Throws `SettingsRefused` when `check` throws or the file moved on; the original is not touched before publication.
  replace(root: SettingsRoot, check: (path: string) => Promise<void>, publish?: PublishOptions): Promise<void>;
}

/** What a publish does around the write: before the backup, and what the caller expects to still be there. */
export interface PublishOptions {
  readonly ready?: () => Promise<void>;
  readonly expected?: SettingsSnapshot;
}

interface SettingsFileOptions {
  readonly path: string;
  readonly backupDir: string;
  readonly now?: () => Date;
  readonly intent?: "create";
  readonly expected?: SettingsSnapshot;
}

/** Create a writer and its per-instance edit queue. */
export function createSettingsFile(options: SettingsFileOptions): SettingsFile {
  let queue: Promise<unknown> = Promise.resolve();
  let writeTarget: string | undefined;

  return {
    path: options.path,
    read: async () => JSON.parse(await readFile(writeTarget ?? options.path, "utf8")) as SettingsRoot,
    readSnapshot: async () => {
      const target = await realpath(writeTarget ?? options.path);
      const text = await readFile(target, "utf8");
      return { root: JSON.parse(text) as SettingsRoot, snapshot: { target, text } };
    },
    exclusive(edit) {
      const run = queue.then(async () => {
        if (options.intent === "create") return edit();
        return withSettingsGuard(options, async (target) => {
          writeTarget = target;
          try {
            return await edit();
          } finally {
            writeTarget = undefined;
          }
        });
      });
      queue = run.catch(() => undefined);
      return run;
    },
    replace: (root, check, publish) => replaceSettings(options, writeTarget, root, check, publish),
  };
}

async function withSettingsGuard<T>(options: SettingsFileOptions, edit: (target: string) => Promise<T>): Promise<T> {
  const target = await realpath(options.path).catch((error: NodeJS.ErrnoException) => {
    if (options.expected !== undefined && error.code === "ENOENT") throw changedSettings(options.path);
    throw error;
  });
  const lock = join(dirname(target), `.${basename(target)}.lock`);
  try {
    await mkdir(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new SettingsRefused(`${options.path} is being edited; retry after the other edit ends (if no writer is running, remove the empty lock directory ${lock})`);
  }
  try {
    return await edit(target);
  } finally {
    await rmdir(lock);
  }
}

function changedSettings(path: string): SettingsRefused {
  return new SettingsRefused(`${path} changed before saving`);
}

async function confirmSnapshot(path: string, target: string, expected?: SettingsSnapshot): Promise<void> {
  const currentTarget = await realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw changedSettings(path);
    throw error;
  });
  if (currentTarget !== target || (expected !== undefined && expected.target !== target)) throw changedSettings(path);
  if (expected === undefined) return;
  const currentText = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw changedSettings(path);
    throw error;
  });
  if (currentText !== expected.text) throw changedSettings(path);
}

async function replaceSettings(
  options: SettingsFileOptions,
  writeTarget: string | undefined,
  root: SettingsRoot,
  check: (path: string) => Promise<void>,
  publish?: PublishOptions,
): Promise<void> {
  // Rename the file itself, not a symlink to it. First-time setup must still find the path empty when it publishes.
  const target = writeTarget ?? options.path;
  // What this write expects to find: the caller's read of the file for a panel, else the snapshot the CLI passed in.
  const expected = publish?.expected ?? options.expected;
  if (expected !== undefined) await confirmSnapshot(options.path, target, expected);
  const original = options.intent === "create" ? undefined : await stat(target);
  const id = randomUUID();
  const candidate = join(dirname(target), `.${basename(target)}.${id}.tmp`);
  if (original === undefined) await mkdir(dirname(target), { recursive: true });
  try {
    await stageSettings(candidate, root, original);
    try {
      await check(candidate);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replaceAll(candidate, options.path) : "the settings would not load";
      throw new SettingsRefused(detail);
    }
    await publish?.ready?.();
    if (original === undefined) {
      // Publish a first config without replacing a file or symlink created after the existence check.
      await link(candidate, target);
    } else {
      await backupSettings(options, target, id);
      // Also catch an editor (which does not take Pivot's guard) saving during staging or backup.
      await confirmSnapshot(options.path, target, expected);
      await rename(candidate, target);
    }
  } finally {
    await rm(candidate, { force: true });
  }
}

/** Publish a CLI-produced settings object without requiring the rest of the config to be bootable yet. */
export async function writeCliSettings(path: string, root: SettingsRoot, expected: SettingsSnapshot | undefined): Promise<void> {
  const settings = createSettingsFile({ path, backupDir: join(stateDirOf(dirname(path)), "backups"), intent: expected === undefined ? "create" : undefined, expected });
  await settings.exclusive(() => settings.replace(root, async (candidate) => {
    // Setup checks its own extension; migration may run before the installed packages and config are in sync.
    const staged: unknown = JSON.parse(await readFile(candidate, "utf8"));
    if (typeof staged !== "object" || staged === null || Array.isArray(staged)) throw new Error("the settings must be a JSON object");
  }));
}

async function backupSettings(options: SettingsFileOptions, target: string, id: string): Promise<void> {
  const stamp = (options.now?.() ?? new Date()).toISOString().replaceAll(":", "-");
  await mkdir(options.backupDir, { recursive: true, mode: 0o700 });
  try {
    await copyFile(target, join(options.backupDir, `config-${stamp}.json`), constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    await copyFile(target, join(options.backupDir, `config-${stamp}-${id}.json`), constants.COPYFILE_EXCL);
  }
}

async function stageSettings(candidate: string, root: SettingsRoot, original: { mode: number; uid: number; gid: number } | undefined): Promise<void> {
  const mode = original === undefined ? 0o600 : original.mode & 0o777;
  const handle = await open(candidate, "wx", mode);
  try {
    await handle.writeFile(`${JSON.stringify(root, null, 2)}\n`);
    if (original !== undefined) {
      const { uid, gid } = await handle.stat();
      // Unlike a truncate, rename installs a new inode, which must stay readable by the original owner.
      if (uid !== original.uid || gid !== original.gid) await handle.chown(original.uid, original.gid);
    }
    await handle.chmod(mode);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
