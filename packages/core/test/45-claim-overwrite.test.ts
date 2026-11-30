// Issue #45: a writer stopped while replacing claim.json must leave the previous claim readable.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createFileClaimStore } from "../src/claim-store.ts";

const STORE_URL = pathToFileURL(join(import.meta.dirname, "../src/claim-store.ts")).href;

// The child writes a small claim, then a ~1 MB one past its file-size limit (`ulimit -f 64`, at most 64 KiB). Node ignores
// SIGXFSZ, so the second write fails with EFBIG part-way through: a deterministic stand-in for a writer stopped mid-write.
const CHILD = `
import { createFileClaimStore } from ${JSON.stringify(STORE_URL)};
const store = createFileClaimStore(process.argv[1]);
await store.put({ assignment: 1, evidence: { summary: "first", command: { run: "true", result: "ok" } }, at: 1 });
await store.put({ assignment: 1, evidence: { summary: "x".repeat(1 << 20), command: { run: "true", result: "ok" } }, at: 2 });
`;

test("claim store: a writer stopped mid-overwrite leaves the previous claim readable (#45)", { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-claim-45-"));
  try {
    const child = spawnSync(
      "/bin/sh",
      ["-c", 'ulimit -f 64 && exec "$0" --input-type=module -e "$1" "$2"', process.execPath, CHILD, dir],
      { encoding: "utf8" },
    );
    assert.match(child.stderr, /EFBIG/, `the second write fails part-way (status ${child.status})`);
    const claim = await createFileClaimStore(dir).read(1);
    assert.equal(claim?.at, 1, "the first claim survives");
    assert.deepEqual(readdirSync(dir), ["claim.json"], "the failed write leaves no partial file behind");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
