import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { LOG_KEEP, LOG_KEEP_MAX, LOG_MAX_BYTES, logRotationOf, rotateLog } from "../src/log-rotate.ts";

const dir = mkdtempSync(join(tmpdir(), "pivot-log-rotate-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("a log past maxBytes is copied to .1, older copies shift, the oldest past keep goes, and the file is emptied in place", async () => {
  const path = join(dir, "pivot.out.log");
  // The writer holds the file open for append, as launchd does.
  const fd = openSync(path, "a");
  try {
    for (const round of [1, 2, 3]) {
      writeSync(fd, `round ${round} `.repeat(20));
      assert.equal(await rotateLog(path, { maxBytes: 100, keep: 2 }), true);
    }
    writeSync(fd, "after");
    assert.equal(readFileSync(path, "utf8"), "after", "the next append lands at the new start: no hole");
    assert.match(readFileSync(`${path}.1`, "utf8"), /^round 3/);
    assert.match(readFileSync(`${path}.2`, "utf8"), /^round 2/);
    assert.equal(existsSync(`${path}.3`), false, "round 1 fell off past keep");
  } finally {
    closeSync(fd);
  }
});

test("a log at or under maxBytes, or missing, is left alone", async () => {
  const path = join(dir, "small.log");
  writeFileSync(path, "x".repeat(100));
  assert.equal(await rotateLog(path, { maxBytes: 100, keep: 3 }), false);
  assert.equal(statSync(path).size, 100);
  assert.equal(await rotateLog(join(dir, "missing.log"), { maxBytes: 1, keep: 3 }), false);
  appendFileSync(path, "y");
  assert.equal(await rotateLog(path, { maxBytes: 100, keep: 3 }), true);
});

test("logs.maxBytes and logs.keep come from the settings file, defaulting to 10 MiB and 5", () => {
  assert.deepEqual(logRotationOf({}), { maxBytes: LOG_MAX_BYTES, keep: LOG_KEEP });
  assert.deepEqual(logRotationOf({ logs: { maxBytes: 2048, keep: 2 } }), { maxBytes: 2048, keep: 2 });
  assert.deepEqual(logRotationOf({ logs: { maxBytes: -1, keep: 0 } }), { maxBytes: LOG_MAX_BYTES, keep: LOG_KEEP });
  assert.deepEqual(logRotationOf(null), { maxBytes: LOG_MAX_BYTES, keep: LOG_KEEP });
  // Read as raw JSON, so the bounds are this function's: a number literal past 1.8e308 parses to Infinity, which must not reach a loop.
  assert.deepEqual(logRotationOf(JSON.parse('{"logs":{"maxBytes":1e309,"keep":1e309}}')), { maxBytes: LOG_MAX_BYTES, keep: LOG_KEEP });
  assert.deepEqual(logRotationOf({ logs: { keep: 2.5 } }).keep, LOG_KEEP);
  assert.deepEqual(logRotationOf({ logs: { keep: 1_000_000 } }).keep, LOG_KEEP_MAX);
});

test("a lowered keep removes every older copy on the next rotation", async () => {
  const path = join(dir, "lowered.log");
  for (const index of [1, 2, 3, 4, 5]) writeFileSync(`${path}.${index}`, `old ${index}`);
  writeFileSync(path, "z".repeat(200));
  assert.equal(await rotateLog(path, { maxBytes: 100, keep: 2 }), true);
  assert.deepEqual([1, 2, 3, 4, 5].map((index) => existsSync(`${path}.${index}`)), [true, true, false, false, false]);
  assert.equal(readFileSync(`${path}.2`, "utf8"), "old 1");
});
