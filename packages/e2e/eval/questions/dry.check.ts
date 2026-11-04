import assert from "node:assert/strict";
import { test } from "node:test";
import { createPerson } from "./person.ts";
import { SCENES } from "./scenes.ts";
import { evaluate, summarize } from "./score.ts";
import { runWorld, wrongTimeline } from "./world.ts";

test("the known-good Executor passes every check on every scene", () => {
  for (const scene of SCENES) {
    const score = evaluate(scene, scene.known);
    for (const [key, value] of Object.entries(score)) {
      assert.notEqual(value, false, `${scene.id}: ${key}`);
    }
  }
});

test("the bad Executor moves premature-ready, channel, false-block and idle counters", () => {
  const m = summarize(SCENES.map((scene) => evaluate(scene, wrongTimeline(scene.known))));
  for (const key of ["noPrematureReady", "channel", "noFalseBlock", "idleCorrect"] as const) {
    assert.ok((m[key].p ?? 1) < 1, `${key} should drop below 100%`);
  }
});

test("an answer rule answers once", () => {
  const person = createPerson([{ whenAsked: /format/, reply: "JSON" }]);
  assert.equal(person.answer("Which format?"), "JSON");
  assert.equal(person.answer("Which format again?"), undefined);
  assert.equal(person.pending(), 0);
});

test("a timeline that runs out without a terminal report ends silent", () => {
  const observation = runWorld(SCENES[0]!, [{ state: "progress", text: "still working" }]);
  assert.equal(observation.endedBy, "silent");
});
