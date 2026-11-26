import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { observeFiles, type Observer } from "../src/observe.ts";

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

async function until(what: string, ready: () => boolean): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function withObserver(observer: Observer, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } finally {
    await observer.close();
  }
}

async function saveUntilLoaded(path: string, text: string, applied: readonly string[]): Promise<void> {
  for (let saves = 0; saves < 10; saves += 1) {
    await writeFile(path, text);
    for (let tries = 0; tries < 80; tries += 1) {
      if (applied.includes(text)) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  throw new Error(`timed out waiting for ${JSON.stringify(text)} to be loaded`);
}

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
  const observer = observeFiles({
    paths: () => [path],
    load: () => readFile(path, "utf8").catch(() => ""),
    apply: (value) => void applied.push(value),
    onError: (error) => assert.fail(String(error)),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  await withObserver(observer, async () => {
    await mkdir(home, { recursive: true });
    await saveUntilLoaded(path, "Main's rules.", applied);
  });
});

test("an edit to a watched file reaches a load, and nothing loads after close", async () => {
  const path = join(dir, "watched.md");
  await writeFile(path, "one");
  const applied: string[] = [];
  const observer = observeFiles({
    paths: () => [path],
    load: () => readFile(path, "utf8"),
    apply: (value) => void applied.push(value),
    onError: (error) => assert.fail(String(error)),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  await withObserver(observer, () => saveUntilLoaded(path, "two", applied));
  await writeFile(path, "three");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(applied.includes("three"), false, "a closed observer watches nothing");
});
