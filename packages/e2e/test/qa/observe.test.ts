// #695: the observation records answer the three incidents in an isolated host without hand reconstruction. Each replay
// runs in its own temporary home with a real telemetry.sqlite and reads the records back.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { recordCost, replayEmptyToolResult, replaySteerAsQueue, telemetryPathOf } from "./observe.ts";

const OPTIONS = { timeout: 120_000 };

async function home(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-observe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a steer delivered as a queue: the records show the mode was right and the placement diverged", OPTIONS, async (t) => {
  const dir = await home(t);
  const incident = await replaySteerAsQueue(join(dir, "incident"));
  assert.equal(incident.chosen, "steer", "the receive record says the message resolved to steer");
  assert.equal(incident.admission, "queued", "Durable admitted it to the queue while the run was going");
  assert.equal(incident.joined, false, "the busy period that placed it started after it was queued: the next run took it");
  assert.equal(typeof incident.waitMs, "number", "the placement record carries the wait it measured");
  assert.equal(incident.linked, true, "the admission span links the receive span: trigger → submission");
  assert.ok(incident.records.some((line) => line.startsWith("pivot.submission") && line.includes('"stage":"placed"')), "the placed submission record is among them");
  assert.match(incident.answer, /first divergence: placement/);

  // The control: the same message when the held run reaches a tool call. The steer joins that same run.
  const control = await replaySteerAsQueue(join(dir, "control"), { withBoundary: true });
  assert.equal(control.chosen, "steer");
  assert.equal(control.joined, true, "with a boundary the steered message joined the run that was going");
  assert.match(control.answer, /first divergence: none/);
});

test("an empty error tool result is recorded with the shape that tells it apart", OPTIONS, async (t) => {
  const dir = await home(t);
  const dev = await replayEmptyToolResult(join(dir, "dev"), { profile: "dev" });
  assert.equal(dev.shape, "empty-blocks", "an error result whose content is an empty list");
  assert.equal(dev.isError, true);
  assert.ok(dev.records[0]?.includes('"tool.name":"empty_failure"'), "the record names the tool");
  assert.ok(dev.records[0]?.includes('"blocks":0'));
  assert.match(dev.answer, /first divergence: the tool's own result is empty/);

  const prod = await replayEmptyToolResult(join(dir, "prod"), { profile: "prod" });
  assert.equal(prod.shape, "empty-blocks");
  assert.ok(!prod.records[0]?.includes("text.sample"), "the prod profile keeps no content sample");
});

test("the records cost bytes in telemetry.sqlite and no model tokens", OPTIONS, async (t) => {
  const dir = await home(t);
  const replays = join(dir, "steer");
  await replaySteerAsQueue(replays);
  const cost = await recordCost(telemetryPathOf(replays));
  assert.ok(cost.rows > 0 && cost.bytes > 0, "spans were stored");
  assert.ok(cost.byName["pivot.receive"] !== undefined, "the input record is counted by name");
  assert.ok(cost.byName["pivot.submission"] !== undefined, "the submission records are counted by name");
  assert.ok(cost.bytes < cost.fileBytes, "the store file also holds its schema and empty pages");
});
