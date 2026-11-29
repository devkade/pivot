// Exercise observer registration failures at the filesystem edge for #78.
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { observeFiles } from "../src/observe.ts";

// #78: a failed re-arm used to leave even a readable file without a watcher.
test("reports a failed watch re-arm and resumes watching without an explicit reload", { timeout: 5_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-watch-registration-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  await writeFile(path, "before");
  const watch = fs.watch;
  const emfile = Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" });
  let registrations = 0;
  const errors: unknown[] = [];
  const settle = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  const waits = [settle.promise, retry.promise];
  const recovered = Promise.withResolvers<string>();
  const edited = Promise.withResolvers<string>();
  const observer = observeFiles<string>({
    paths: () => [path],
    load: () => readFile(path, "utf8"),
    apply: (value) => {
      if (registrations === 2 && value === "before") recovered.resolve(value);
      if (value === "after") edited.resolve(value);
    },
    onError: (error) => void errors.push(error),
    delay: () => waits.shift() ?? Promise.resolve(),
  });
  t.after(async () => {
    settle.resolve();
    retry.resolve();
    await observer.close();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(fs, "watch", (...args: Parameters<typeof fs.watch>) => {
    registrations += 1;
    if (registrations !== 1) return Reflect.apply(watch, fs, args);
    throw emfile;
  });
  syncBuiltinESMExports();

  observer.reload();
  settle.resolve();
  await setImmediate();
  assert.equal(errors.length, 1, "the failed re-arm must reach onError");
  assert.match(String(errors[0]), /EMFILE/);

  retry.resolve();
  assert.equal(await recovered.promise, "before", "recovery catches up without waiting for another edit");
  await writeFile(path, "after");
  assert.equal(await edited.promise, "after");
});

// Persistent registration failures must not turn the observer into a poller.
test("reports persistent watch failures and stops after one delayed retry", async (t) => {
  const emfile = new Error("EMFILE: too many open files");
  const errors: unknown[] = [];
  const retry = Promise.withResolvers<void>();
  const retryMs = 200;
  const watch = t.mock.method(fs, "watch", () => {
    throw emfile;
  });
  syncBuiltinESMExports();
  const observer = observeFiles({
    paths: () => [join(tmpdir(), "config.json")],
    load: async () => undefined,
    apply: () => undefined,
    onError: (error) => void errors.push(error),
    delay: (ms) => ms === retryMs ? retry.promise : Promise.resolve(),
    retryMs,
  });
  t.after(async () => {
    await observer.close();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  assert.equal(watch.mock.callCount(), 1, "registration is not retried before the delay");
  retry.resolve();
  await setImmediate();
  assert.equal(watch.mock.callCount(), 2, "a failed retry must not start another retry");
  assert.deepEqual(errors.map((error) => error instanceof Error && error.cause), [emfile, emfile]);
});
