import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadOrCreateToken } from "../src/token.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-console-token-"));
after(() => rm(dir, { recursive: true, force: true }));

test("a fresh token file is created once, mode 0600, and a second start reads the same token back", async () => {
  const path = join(dir, "console.token");
  const first = await loadOrCreateToken(path);
  const second = await loadOrCreateToken(path);
  assert.equal(first, second);
  assert.match(first, /^[0-9a-f]{48}$/);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("a token file with the wrong permissions is regenerated and rewritten 0600", async () => {
  const { writeFile, chmod } = await import("node:fs/promises");
  const path = join(dir, "loose.token");
  await writeFile(path, "a".repeat(48));
  await chmod(path, 0o644);
  const token = await loadOrCreateToken(path);
  assert.notEqual(token, "a".repeat(48));
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("an empty or garbage token file is regenerated", async () => {
  const { writeFile, chmod } = await import("node:fs/promises");
  for (const content of ["", "not-hex-at-all", "a".repeat(10)]) {
    const path = join(dir, `garbage-${content.length}.token`);
    await writeFile(path, content);
    await chmod(path, 0o600);
    const token = await loadOrCreateToken(path);
    assert.match(token, /^[0-9a-f]{48}$/);
    assert.notEqual(token, content);
  }
});
