import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { grown, lowered, runRatchet, slack } from "./ratchet.ts";

const BASELINE = { files: { "a.ts": 500, "b.ts": 450 } };

describe("the baseline ratchet", () => {
  it("reports a count past its baseline, and a key the baseline lacks, as growth", () => {
    assert.deepEqual(grown(BASELINE, { files: { "a.ts": 501, "b.ts": 450, "c.ts": 401 } }), [
      { group: "files", key: "a.ts", was: 500, now: 501 },
      { group: "files", key: "c.ts", was: 0, now: 401 },
    ]);
  });

  it("reports a count below its baseline, a key gone included, as slack", () => {
    assert.deepEqual(slack(BASELINE, { files: { "a.ts": 480 } }), [
      { group: "files", key: "a.ts", was: 500, now: 480 },
      { group: "files", key: "b.ts", was: 450, now: 0 },
    ]);
  });

  it("lowers to the current counts, drops keys at 0, and never raises a count or adds a key", () => {
    assert.deepEqual(lowered(BASELINE, { files: { "a.ts": 600, "c.ts": 700 } }), { files: { "a.ts": 500 } });
  });

  const temp = mkdtemp(join(tmpdir(), "pivot-ratchet-"));
  after(async () => rm(await temp, { recursive: true, force: true }));

  it("fails on growth and on slack, and --update removes the slack, reports it, and still fails the growth", async () => {
    const path = join(await temp, "baseline.json");
    await writeFile(path, JSON.stringify(BASELINE));
    const current = { files: { "a.ts": 520, "b.ts": 400 } };
    assert.equal(runRatchet(path, BASELINE, false).exitCode, 0);
    assert.equal(runRatchet(path, current, false).exitCode, 1);
    const run = runRatchet(path, current, true);
    assert.deepEqual([run.grown.map((c) => c.key), run.slack.map((c) => c.key), run.exitCode], [["a.ts"], ["b.ts"], 1]);
    assert.equal(runRatchet(path, { files: { "a.ts": 500, "b.ts": 400 } }, false).exitCode, 0);
    assert.equal(await readFile(path, "utf8"), `${JSON.stringify({ files: { "a.ts": 500, "b.ts": 400 } }, null, 2)}\n`);
  });
});
