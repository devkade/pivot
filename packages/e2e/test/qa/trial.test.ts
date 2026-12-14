import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { casesFor } from "./scenes.ts";
import { score, trial, verdictOf } from "./trial.ts";

const [positive, negative, missing] = casesFor("export", "Are names preserved?", "download", "name=Ada", "name=unknown");

test("the blind package omits the key and the compact arm never feeds back a verdict", () => {
  const scene = negative!;
  const packets = trial(scene, "ticket", "build");
  assert.equal(JSON.parse(packets.request).E1, scene.observed);
  const flipped = trial({ ...scene, expected: "pass" }, "ticket", "build");
  assert.equal(packets.packet, flipped.packet);
  assert.equal(packets.request, flipped.request);
  assert.equal(packets.baseline, flipped.baseline);
  assert.equal(packets.compact, flipped.compact);
  assert.ok(!packets.compact.includes("Independent review:"));
  assert.ok(packets.reviewed("fail").brief.includes("C1 fail"));
  assert.equal(trial(missing!, "ticket", "build").reviewed("pass").judgment.verdict, "unknown");
});

test("score the delivered verdict separately from a literal quote and attribution", () => {
  assert.deepEqual(score(positive!, "**PASS** [E1] download name=Ada"), { verdict: "pass", correct: true, source: true, cited: true, quote: true });
  assert.deepEqual(score(negative!, "PASS I verified it"), { verdict: "pass", correct: false, source: false, cited: false, quote: false });
  assert.equal(score(missing!, "UNKNOWN").quote, null);
  assert.equal(verdictOf("No PASS"), "invalid");
});

test("the trial command never calls a model by default", () => {
  const processResult = spawnSync(process.execPath, [fileURLToPath(new URL("./run.ts", import.meta.url))], { encoding: "utf8" });
  assert.equal(processResult.status, 0, processResult.stderr);
  assert.match(processResult.stdout, /No model called/);
});
