// The one writer of the settings file while Pivot runs. The page's Extensions panel and its Models view both read the
// whole file, change their own part and write the whole file back; each used to queue only its own clicks, so a model
// change and an entry change made together could each read the old file, and the later write silently undid the other.
// Every edit now runs through this one queue: an edit reads the file only once the previous edit has written it.
//
// A write is checked before the file is touched: the new text goes to a copy beside it, the caller's check (the loader a
// boot runs) reads that copy, the previous file is copied to the backups directory, and one rename replaces the file.
import { chmod, copyFile, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ConfigError } from "./config-error.ts";

export type SettingsRoot = Record<string, unknown>;

// The caller's check refused the written copy. `message` names the settings file, never the copy.
export class SettingsRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsRefused";
  }
}

export interface SettingsFile {
  readonly path: string;
  read(): Promise<SettingsRoot>;
  // Runs `edit` alone: no other edit of this file starts until it settles, so what it read is what it replaces.
  exclusive<T>(edit: () => Promise<T>): Promise<T>;
  // Writes `root` in place of the file: on a copy first, checked by `check`, then `ready` (whatever must not fail once the
  // file has changed), then the backup and one rename. Call it inside `exclusive`. Throws `SettingsRefused` when `check`
  // throws, and leaves the file untouched on any failure.
  replace(root: SettingsRoot, check: (path: string) => Promise<void>, ready?: () => Promise<void>): Promise<void>;
}

export function createSettingsFile(options: { readonly path: string; readonly backupDir: string; readonly now?: () => Date }): SettingsFile {
  const now = options.now ?? (() => new Date());
  let queue: Promise<unknown> = Promise.resolve();

  return {
    path: options.path,
    read: async () => JSON.parse(await readFile(options.path, "utf8")) as SettingsRoot,
    exclusive(edit) {
      const run = queue.then(edit);
      queue = run.catch(() => undefined);
      return run;
    },
    async replace(root, check, ready) {
      // The file itself, not a link to it: the rename below replaces what it names.
      const target = await realpath(options.path);
      const mode = (await stat(target)).mode & 0o777;
      const candidate = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`);
      try {
        await rm(candidate, { force: true });
        const handle = await open(candidate, "wx", mode);
        try {
          await handle.writeFile(`${JSON.stringify(root, null, 2)}\n`);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await chmod(candidate, mode);
        try {
          await check(candidate);
        } catch (error) {
          const detail = error instanceof ConfigError || error instanceof Error ? error.message.replaceAll(candidate, options.path) : "the settings would not load";
          throw new SettingsRefused(detail);
        }
        await ready?.();
        await mkdir(options.backupDir, { recursive: true, mode: 0o700 });
        await copyFile(target, join(options.backupDir, `config-${now().toISOString().replaceAll(":", "-")}.json`));
        await rename(candidate, target);
      } finally {
        await rm(candidate, { force: true });
      }
    },
  };
}
