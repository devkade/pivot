// Exercise observer registration failures at the filesystem edge for #78.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { waitUntil } from "@pivot/extension-api/testing";
import { observeFiles } from "../src/observe.ts";
import { fakeWatches } from "./kit.ts";

const until = (what: string, ready: () => boolean | Promise<boolean>): Promise<void> => waitUntil(ready, what, { pollMs: 10 });

// #78: a failed re-arm used to leave even a readable file without a watcher.
test("reports a failed watch re-arm and resumes watching without an explicit reload", { timeout: 5_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-watch-registration-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  await writeFile(path, "before");
  const emfile = Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" });
  const applied: string[] = [];
  const errors: unknown[] = [];
  const settle = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  const waits = [settle.promise, retry.promise];
  const watches = fakeWatches();
  const observer = observeFiles<string>({
    paths: () => [path],
    load: () => readFile(path, "utf8"),
    apply: (value) => void applied.push(value),
    onError: (error) => void errors.push(error),
    delay: () => waits.shift() ?? Promise.resolve(),
    watch: watches.watch,
  });
  t.after(async () => {
    settle.resolve();
    retry.resolve();
    await observer.close();
  });
  assert.deepEqual(watches.watching(), [dir], "the file is watched through its own directory");

  // The re-arm the first load makes is the one that runs out of file handles.
  watches.failNext(1, emfile);
  observer.reload();
  settle.resolve();
  await until("the failed re-arm", () => errors.length === 1);
  assert.match(String(errors[0]), /EMFILE/);
  assert.deepEqual(watches.watching(), [], "the failed re-arm holds no watch until the retry");

  retry.resolve();
  await until("the re-armed watch and the load it answers", () => watches.watching().length === 1 && applied.length === 2);
  assert.deepEqual(applied, ["before", "before"], "recovery catches up on the file without waiting for another edit, and a readable file is watched again");

  await writeFile(path, "after");
  watches.report(path);
  await until("the load the save causes", () => applied.at(-1) === "after");
});

// Persistent registration failures must not turn the observer into a poller.
test("reports persistent watch failures and stops after one delayed retry", async (t) => {
  const emfile = new Error("EMFILE: too many open files");
  const errors: unknown[] = [];
  const retry = Promise.withResolvers<void>();
  const retryMs = 200;
  let registrations = 0;
  const observer = observeFiles({
    paths: () => [join(tmpdir(), "config.json")],
    load: async () => undefined,
    apply: () => undefined,
    onError: (error) => void errors.push(error),
    delay: (ms) => (ms === retryMs ? retry.promise : Promise.resolve()),
    retryMs,
    watch: () => {
      registrations += 1;
      throw emfile;
    },
  });
  t.after(() => observer.close());

  assert.equal(registrations, 1, "registration is not retried before the delay");
  retry.resolve();
  await until("the retry to fail too", () => errors.length === 2);
  await observer.idle();
  assert.equal(registrations, 2, "a failed retry must not start another retry");
  assert.deepEqual(errors.map((error) => error instanceof Error && error.cause), [emfile, emfile]);
});
