import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { observeFiles, type Observer } from "../src/observe.ts";
import { waitUntil } from "@pivot/extension-api/testing";
import { fakeWatches } from "./kit.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-observe-"));
after(() => rm(dir, { recursive: true, force: true }));

// Every wait of the observer lands here, so a test decides when the settle and retry waits are over.
function heldClock() {
  const waiters: (() => void)[] = [];
  return {
    delay: () => new Promise<void>((resolve) => waiters.push(resolve)),
    pending: () => waiters.length,
    async release(): Promise<void> {
      for (const resolve of waiters.splice(0)) resolve();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const until = (what: string, ready: () => boolean): Promise<void> => waitUntil(ready, what, { pollMs: 5 });

async function withObserver(observer: Observer, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } finally {
    await observer.close();
  }
}

test("with no watch given, the observer registers the platform's own watch on the file's directory", async (t) => {
  const path = join(dir, "platform.md");
  await writeFile(path, "one");
  const registered: { readonly dir: string; readonly listener: (event: string, file: string | null) => void }[] = [];
  // The platform call itself, so the default path is not left to the tests that hand in their own watch. The event is
  // still reported by the test: a real one cannot be waited on.
  t.mock.method(fs, "watch", ((watched: string, listener: (event: string, file: string | null) => void) => {
    registered.push({ dir: watched, listener });
    return { close: () => undefined, on: () => undefined } as unknown as fs.FSWatcher;
  }) as typeof fs.watch);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const applied: string[] = [];
  const observer = observeFiles({
    paths: () => [path],
    load: () => readFile(path, "utf8"),
    apply: (value) => void applied.push(value),
    onError: (error) => assert.fail(String(error)),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  await withObserver(observer, async () => {
    assert.deepEqual(registered.map((entry) => entry.dir), [dir], "the file is watched through its directory");
    await writeFile(path, "two");
    registered[0]!.listener("change", "platform.md");
    await until("the load the platform's event causes", () => applied.includes("two"));
  });
});

test("process exit joins a pending load without blocking on native watch teardown", async () => {
  const watches = fakeWatches();
  const path = join(dir, "settings.json");
  const loading = Promise.withResolvers<void>();
  const result = Promise.withResolvers<string>();
  const applied: string[] = [];
  const observer = observeFiles({
    paths: () => [path], watch: watches.watch, delay: async () => {},
    load: () => { loading.resolve(); return result.promise; },
    apply: (value) => void applied.push(value), onError: assert.fail,
  });
  watches.report(path);
  await loading.promise;
  const closed = observer.close("exiting");
  result.resolve("pending");
  await closed;
  assert.deepEqual(watches.watching(), [dir]);
  watches.report(path);
  await observer.idle();
  assert.deepEqual(applied, ["pending"]);
});

test("a change that lands while a load runs is loaded again", async () => {
  const clock = heldClock();
  const applied: string[] = [];
  let content = "first";
  let loads = 0;
  const observer = observeFiles({
    paths: () => [join(dir, "never-written.md")],
    load: async () => {
      loads += 1;
      const read = content;
      // The save a person makes while the load reads the file.
      if (loads === 1) {
        content = "second";
        observer.reload();
      }
      return read;
    },
    apply: (value) => void applied.push(value),
    onError: (error) => assert.fail(String(error)),
    delay: clock.delay,
  });
  await withObserver(observer, async () => {
    observer.reload();
    await until("the settle wait", () => clock.pending() > 0);
    await clock.release();
    await observer.idle();
    assert.deepEqual(applied, ["first", "second"], "the load that ran on the older generation is followed by another");
  });
});

test("a burst of saves is one load", async () => {
  const clock = heldClock();
  let loads = 0;
  const observer = observeFiles({
    paths: () => [join(dir, "never-written.md")],
    load: async () => {
      loads += 1;
      return "value";
    },
    apply: () => undefined,
    onError: (error) => assert.fail(String(error)),
    delay: clock.delay,
  });
  await withObserver(observer, async () => {
    observer.reload();
    observer.reload();
    observer.reload();
    await until("the settle wait", () => clock.pending() > 0);
    await clock.release();
    await observer.idle();
    assert.equal(loads, 1);
  });
});

test("a half-written file is read once more and then accepted, with nothing reported", async () => {
  const clock = heldClock();
  const applied: string[] = [];
  const errors: unknown[] = [];
  let loads = 0;
  const observer = observeFiles({
    paths: () => [join(dir, "never-written.md")],
    load: async () => {
      loads += 1;
      if (loads === 1) throw new Error("unexpected end of JSON input");
      return "whole";
    },
    apply: (value) => void applied.push(value),
    onError: (error) => void errors.push(error),
    delay: clock.delay,
  });
  await withObserver(observer, async () => {
    observer.reload();
    await until("the settle wait", () => clock.pending() > 0);
    await clock.release();
    await until("the retry wait", () => clock.pending() > 0);
    await clock.release();
    await observer.idle();
    assert.deepEqual(applied, ["whole"]);
    assert.deepEqual(errors, []);
  });
});

test("a file that is still invalid on the second read keeps the last valid value and is reported once", async () => {
  const clock = heldClock();
  const applied: string[] = [];
  const errors: string[] = [];
  let valid = true;
  const observer = observeFiles({
    paths: () => [join(dir, "never-written.md")],
    load: async () => {
      if (!valid) throw new Error("models.main: not a model");
      return "valid";
    },
    apply: (value) => void applied.push(value),
    onError: (error) => void errors.push(error instanceof Error ? error.message : String(error)),
    delay: clock.delay,
  });
  await withObserver(observer, async () => {
    observer.reload();
    await until("the settle wait", () => clock.pending() > 0);
    await clock.release();
    await observer.idle();
    valid = false;
    observer.reload();
    await until("the settle wait", () => clock.pending() > 0);
    await clock.release();
    await until("the retry wait", () => clock.pending() > 0);
    await clock.release();
    await observer.idle();
    assert.deepEqual(applied, ["valid"], "nothing new was applied, so the last valid value still stands");
    assert.deepEqual(errors, ["models.main: not a model"]);
  });
});

test("a file written for the first time under a directory that does not exist yet is picked up", async () => {
  const home = join(dir, "late", "bot");
  const path = join(home, "AGENTS.md");
  const applied: string[] = [];
  const watches = fakeWatches();
  const observer = observeFiles({
    paths: () => [path],
    load: () => readFile(path, "utf8").catch(() => ""),
    apply: (value) => void applied.push(value),
    onError: (error) => assert.fail(String(error)),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    watch: watches.watch,
  });
  assert.deepEqual(watches.watching(), [dir], "a path under a directory that does not exist is watched through its nearest existing ancestor");
  await withObserver(observer, async () => {
    // The directory appears: the entry that moves under the watched ancestor is `late` itself, not a file below it.
    await mkdir(home, { recursive: true });
    await writeFile(path, "Main's rules.");
    watches.report(join(dir, "late"));
    await until("the load of the file the save created", () => applied.includes("Main's rules.") && watches.watching()[0] === home);
    assert.deepEqual(watches.watching(), [home], "the watch moves to the directory that now exists");
  });
});

test("an edit to a watched file reaches a load, and nothing loads after close", async (t) => {
  const path = join(dir, "watched.md");
  await writeFile(path, "one");
  const applied: string[] = [];
  const watches = fakeWatches();
  const observer = observeFiles({
    paths: () => [path],
    load: () => readFile(path, "utf8"),
    apply: (value) => void applied.push(value),
    onError: (error) => assert.fail(String(error)),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    watch: watches.watch,
  });
  // The test closes the observer itself, so a wait that fails closes it too.
  t.after(() => observer.close());
  await writeFile(path, "two");
  watches.report(path);
  await until("the load the save causes", () => applied.includes("two"));
  // The platform's own listener, kept so the observer's closed guard is what is tested rather than the fake's.
  const platform = watches.listeners().at(-1)!;
  await observer.close();
  await writeFile(path, "three");
  platform("change", "watched.md");
  await observer.idle();
  assert.equal(applied.includes("three"), false, "a closed observer watches nothing");
  assert.deepEqual(watches.watching(), [], "the closed observer holds no watch");
});
