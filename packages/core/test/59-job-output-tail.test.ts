// #59: delivery reads a bounded tail even when a pre-existing output file cannot fit in a V8 string.
import assert from "node:assert/strict";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JOB_TAIL_BYTES, readTail } from "../src/jobs.ts";

test("readTail delivers the last bytes of a sparse output larger than V8's string limit", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-job-tail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "job.out");
  const tail = `${"x".repeat(JOB_TAIL_BYTES - 9)}\nTHE-TAIL`;
  const file = await open(path, "w");
  try {
    await file.write(`outside the tail\n${tail}`, 560 * 1024 * 1024, "utf8");
  } finally {
    await file.close();
  }
  const delivered = await readTail(path);
  assert.equal(delivered.length, JOB_TAIL_BYTES);
  assert.equal(delivered, tail);
});

test("readTail decodes the byte window without starting halfway through a UTF-8 character", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-job-tail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "job.out");
  const tail = "é".repeat(JOB_TAIL_BYTES / 2 - 1);
  await writeFile(path, `한${tail}`);
  assert.equal(await readTail(path), tail);
});
