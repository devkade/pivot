import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readProgress, updateProgress } from "../src/work-graph.ts";

test("concurrent progress updates on one work directory all land", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-work-graph-"));
  await Promise.all(["a", "b", "c", "d"].map((id) => updateProgress(dir, (progress) => ({ ...progress, [id]: { status: "claimed" } }))));
  const read = await readProgress(dir);
  assert.equal(read.kind, "progress");
  assert.deepEqual(read.kind === "progress" ? Object.keys(read.progress).sort() : [], ["a", "b", "c", "d"]);
});

test("updating progress that cannot be read changes nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-work-graph-"));
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(join(dir, ".pivot"));
  await writeFile(join(dir, ".pivot", "progress.json"), "not json");
  assert.deepEqual(await updateProgress(dir, () => ({ x: { status: "claimed" } })), { kind: "unreadable" });
});
