import { existsSync, watch, type FSWatcher } from "node:fs";
import { dirname, relative, sep } from "node:path";

// One observer over a set of files: it loads them again whenever one of them changes, and it carries a generation
// counter so a change made while a load runs is never lost. The counter, not the event, is the state: every event
// (and every explicit `reload()`) bumps it, and a load that finishes on an older generation loads again.
//
// Editors save by rename, and a prompt file or a settings file may not exist yet, so the watch is on a directory,
// never on the file: each path is watched through its nearest existing ancestor and events are filtered by the name
// of the path's own segment under it. The watch is re-established before each load, so a file created, deleted or
// moved between loads is followed without a poll.
//
// A failed load keeps the last valid state: the file is read once more after a short wait (a half-written save is
// the common case) and only then reported through `onError`.

// Fixed by the code, not tunables: how long a burst of saves is gathered, and how long a file that failed to load is
// given before it is read once more.
export const SETTLE_MS = 50;
export const RETRY_INVALID_MS = 200;

export interface ObserveInput<T> {
  // The files to follow. Read again before every load, so a settings change that moves them is picked up.
  paths(): readonly string[];
  // Reads and validates the files. Throws on an invalid read; the value it returns is what `apply` receives.
  load(): Promise<T>;
  apply(value: T): void | Promise<void>;
  // Called once per failed load, after the second read failed too.
  onError(error: unknown): void;
  // Every wait goes through this, so a test drives the settle and retry waits instead of sleeping.
  delay(ms: number): Promise<void>;
  settleMs?: number;
  retryMs?: number;
}

export interface Observer {
  // Treats the files as changed: one load runs after the settle wait.
  reload(): void;
  // Settles once the loads queued so far have run; for tests.
  idle(): Promise<void>;
  // Stops watching and settles once the load in flight, if any, has finished. Nothing loads after this.
  close(): Promise<void>;
}

// The directory to watch for `path` and the name under it to filter events by: the file itself when its directory
// exists, otherwise the first missing segment under the nearest existing ancestor.
function watchTarget(path: string): { readonly dir: string; readonly name: string } {
  let dir = dirname(path);
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return { dir, name: relative(dir, path).split(sep)[0] ?? path };
}

export function observeFiles<T>(input: ObserveInput<T>): Observer {
  const settleMs = input.settleMs ?? SETTLE_MS;
  const retryMs = input.retryMs ?? RETRY_INVALID_MS;
  const watchers: FSWatcher[] = [];
  let generation = 0;
  let loaded = 0;
  let closed = false;
  // True from the first unhandled change until the load that covers it has finished: a change that lands meanwhile
  // only bumps the counter, and the running cycle loads again rather than queueing a second settle wait.
  let scheduled = false;
  let work: Promise<void> = Promise.resolve();

  function stopWatching(): void {
    for (const watcher of watchers.splice(0)) watcher.close();
  }

  function startWatching(): void {
    stopWatching();
    if (closed) return;
    const seen = new Set<string>();
    for (const path of input.paths()) {
      const { dir, name } = watchTarget(path);
      const key = `${dir}\u0000${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        // A platform that reports no file name cannot tell us which entry moved, so any event in the directory counts.
        const watcher = watch(dir, (_event, file) => {
          if (file === null || file === undefined || file === name) bump();
        });
        // A watch that dies (its directory was removed) is re-established by the load this bump triggers.
        watcher.on("error", () => bump());
        watchers.push(watcher);
      } catch {
        // A directory that cannot be watched right now is picked up by the next load, which watches it again.
      }
    }
  }

  function bump(): void {
    if (closed) return;
    generation += 1;
    if (scheduled) return;
    scheduled = true;
    work = work.then(cycle);
  }

  async function attempt(): Promise<T> {
    try {
      return await input.load();
    } catch {
      // The common failure is a half-written file: read it once more before anyone is told.
      await input.delay(retryMs);
      return await input.load();
    }
  }

  async function cycle(): Promise<void> {
    await input.delay(settleMs);
    while (!closed && loaded !== generation) {
      const at = generation;
      // Before the load, so a change that lands while it runs bumps the counter past `at` and the loop runs again.
      startWatching();
      loaded = at;
      try {
        await input.apply(await attempt());
      } catch (error) {
        input.onError(error);
      }
    }
    scheduled = false;
  }

  startWatching();

  return {
    reload: bump,
    async idle() {
      for (;;) {
        const before = work;
        await work.catch(() => undefined);
        if (before === work) return;
      }
    },
    async close() {
      closed = true;
      stopWatching();
      await work.catch(() => undefined);
    },
  };
}
