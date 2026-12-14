// The host child's side of a handover (#695): what held a drain, how long it waited and how it ended.
import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { ACTIVATE_RECORD, activateWithRecord, DRAIN_RECORD, drainWithRecord, pendingAttributes } from "../src/drain-record.ts";

const PENDING = { tickets: 1, jobs: 0, compactions: 0, tasks: 3, calls: 2, writes: 1, sources: 1 };

test("a completed drain records what was pending when it was asked for and how long it took", async () => {
  const telemetry = new InMemoryTelemetryContext();
  await drainWithRecord(telemetry, { drain: 1, generation: 4 }, { pendingWork: async () => PENDING, drain: async () => undefined }, new AbortController().signal);
  const [record] = telemetry.getSpans().filter((span) => span.name === DRAIN_RECORD);
  assert.equal(record?.attributes.outcome, "drained");
  assert.equal(record?.attributes.drain, 1);
  assert.equal(record?.attributes["pending.calls"], 2);
  assert.equal(record?.attributes["pending.sources"], 1);
  assert.equal(typeof record?.attributes["drain.ms"], "number");
});

test("a drain the supervisor's wait cancelled records `resumed`, and a failed one records `failed`", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const controller = new AbortController();
  await assert.rejects(
    drainWithRecord(
      telemetry,
      { drain: 2 },
      {
        pendingWork: async () => PENDING,
        drain: async () => {
          controller.abort();
          throw new Error("Drain cancelled");
        },
      },
      controller.signal,
    ),
  );
  await assert.rejects(
    drainWithRecord(
      telemetry,
      { drain: 3 },
      {
        pendingWork: async () => undefined,
        drain: async () => {
          throw new Error("storage failed");
        },
      },
      new AbortController().signal,
    ),
  );
  assert.deepEqual(
    telemetry
      .getSpans()
      .filter((span) => span.name === DRAIN_RECORD)
      .map((span) => span.attributes.outcome),
    ["resumed", "failed"],
  );
});

test("an activation is recorded with its duration, whether it completed or failed", async () => {
  const telemetry = new InMemoryTelemetryContext();
  await activateWithRecord(telemetry, { generation: 5 }, async () => undefined);
  await assert.rejects(activateWithRecord(telemetry, { generation: 5 }, async () => Promise.reject(new Error("not ready"))));
  const spans = telemetry.getSpans().filter((span) => span.name === ACTIVATE_RECORD);
  assert.deepEqual(
    spans.map((span) => span.attributes.outcome),
    ["activated", "failed"],
  );
  assert.equal(typeof spans[0]?.attributes["activate.ms"], "number");
  assert.equal(spans[0]?.attributes.generation, 5);
});

test("pending counts become one attribute each, and absent counts add nothing", () => {
  assert.deepEqual(pendingAttributes({ calls: 2, writes: 0 }), { "pending.calls": 2, "pending.writes": 0 });
  assert.deepEqual(pendingAttributes(undefined), {});
});
