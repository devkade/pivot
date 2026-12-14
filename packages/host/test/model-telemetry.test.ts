import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  createAssistantMessageEventStream,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext, type RecordedTelemetryMeasurement, type RecordedTelemetrySpan, type TelemetrySpan } from "@earendil-works/pi-telemetry";
import { DatabaseSync } from "node:sqlite";
import { openTelemetry } from "../src/telemetry.ts";
import { labelRequest } from "@pivot/core/testing";
import { POLL_SPAN, REQUEST_SPAN, withRequestTelemetry } from "../src/model-telemetry.ts";
import { buildModels, openPiModels } from "../src/models.ts";

// The seam Durable calls is the `Models` object Pivot builds, over pi-coding-agent's `ModelRuntime`, which opens no
// `pi.ai.request` span itself. The e2e kit's `createModels()` + faux providers (`packages/e2e/test/kit.ts`) does open
// them, so a test there would pass while production recorded nothing; these tests run the shipped shape instead.
const dir = await mkdtemp(join(tmpdir(), "pivot-model-telemetry-"));
after(() => rm(dir, { recursive: true, force: true }));
let counter = 0;

const usage = {
  input: 120,
  output: 7,
  cacheRead: 4,
  cacheWrite: 2,
  totalTokens: 133,
  cost: { input: 0.12, output: 0.14, cacheRead: 0.004, cacheWrite: 0.006, total: 0.27 },
};

const context: Context = { messages: [{ role: "user", content: "hello", timestamp: 1 }] };

async function shipped(options: Parameters<typeof fauxProvider>[0] = {}) {
  const base = join(dir, `runtime${counter++}`);
  const authPath = `${base}-auth.json`;
  const modelsPath = `${base}-models.json`;
  // A login Pi can hand the faux provider: `ModelRuntime` refuses a provider no credential covers.
  await writeFile(authPath, JSON.stringify({ "faux-main": { type: "api_key", key: "faux-key" } }), { mode: 0o600 });
  await writeFile(modelsPath, JSON.stringify({ providers: {} }));
  const runtime = await openPiModels({ authPath, modelsPath });
  const faux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "m1", reasoning: true }], ...options });
  runtime.registerNativeProvider(faux.provider);
  const host = await buildModels(
    { path: "/tmp/settings.json", models: { main: { provider: "faux-main", model: "m1" }, executor: { provider: "faux-main", model: "m1" } } },
    runtime,
  );
  const model = host.models.getModel("faux-main", "m1") as Model<Api>;
  return { runtime, models: host.models, faux, model };
}

// A `Models` that mimics the missing observer: it answers with a scripted message and opens no telemetry of its own.
function scripted(message: AssistantMessage): Models {
  const stream = () => {
    const events = createAssistantMessageEventStream();
    queueMicrotask(() => {
      events.push({ type: "done", reason: "stop", message });
      events.end(message);
    });
    return events;
  };
  return {
    getModel: () => ({ id: "stub-1", provider: "stub", api: "stub-api" }) as Model<Api>,
    streamSimple: stream,
    completeSimple: () => Promise.resolve(message),
    fetchDeferred: () => Promise.resolve(message),
  } as unknown as Models;
}

function spansNamed(telemetry: InMemoryTelemetryContext, name: string): RecordedTelemetrySpan[] {
  return telemetry.getSpans().filter((span) => span.name === name);
}

// The span settles a few microtasks after the answer is handed to the caller (`lazyStream` reports the result after it
// has ended the stream), so a test waits for it rather than reading a half-open span.
async function settledSpans(telemetry: InMemoryTelemetryContext, name: string, count: number): Promise<RecordedTelemetrySpan[]> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const spans = spansNamed(telemetry, name);
    if (spans.length === count && spans.every((span) => span.settled)) return spans;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return assert.fail(`expected ${count} settled ${name} span(s), saw ${JSON.stringify(spansNamed(telemetry, name).map((span) => [span.name, span.settled]))}`);
}

function measurementsNamed(telemetry: InMemoryTelemetryContext, name: string): RecordedTelemetryMeasurement[] {
  return telemetry.getMetrics().filter((measurement) => measurement.name === name);
}

function phaseOf(telemetry: InMemoryTelemetryContext): RecordedTelemetrySpan {
  return telemetry.getSpans().find((span) => span.name === "pi.durable.phase")!;
}

test("reusing the Host's models for another settings pass keeps one request span", async () => {
  const { models, model, faux } = await shipped();
  faux.setResponses([fauxAssistantMessage("hi")]);
  const choice = { provider: "faux-main", model: "m1" };
  const next = await buildModels({ path: "settings.json", models: { main: choice, executor: choice } }, models);
  const telemetry = new InMemoryTelemetryContext();
  await telemetry.startSpan({ name: "pi.durable.phase" }, (phase) => next.models.streamSimple(model, context, { telemetry: phase }).result());
  await settledSpans(telemetry, REQUEST_SPAN, 1);
  assert.equal(next.models, models);
});

test("a model call is one pi.ai.request span with the terminal usage, cost and stop, under the caller's span", async () => {
  const message = { ...fauxAssistantMessage("hi", { responseId: "stub-response" }), usage };
  const models = withRequestTelemetry(scripted(message));
  const telemetry = new InMemoryTelemetryContext();

  // The caller's span stands where Durable's `pi.durable.phase` span stands: `options.telemetry` is a span, not a root.
  const answered = await telemetry.startSpan({ name: "pi.durable.phase", attributes: { phase: "request" } }, (phase: TelemetrySpan) =>
    models.streamSimple((models.getModel("stub", "stub-1") as Model<Api>), context, { telemetry: phase, reasoning: "medium" }).result(),
  );

  assert.equal(answered.stopReason, "stop");
  const [request] = await settledSpans(telemetry, REQUEST_SPAN, 1);
  assert.equal(request!.parentId, phaseOf(telemetry).id, "nested under the generation's phase span");
  assert.deepEqual(
    { ...request!.attributes },
    {
      provider: "stub",
      model: "stub-1",
      api: "stub-api",
      reasoning: "medium",
      stop: "stop",
      "usage.input": 120,
      "usage.output": 7,
      "usage.cache_read": 4,
      "usage.cache_write": 2,
      "cost.total": 0.27,
      "response.id": "stub-response",
    },
  );
  assert.deepEqual(request!.status, { status: "ok" });
  assert.ok(request!.events.some((event) => event.name === "pi.ai.first_chunk"), "the first chunk is timed");
  assert.deepEqual(
    measurementsNamed(telemetry, "pi.ai.request.duration").map((measurement) => ({ ...measurement.attributes })),
    [{ provider: "stub", model: "stub-1", stop: "stop" }],
  );
  assert.deepEqual(
    measurementsNamed(telemetry, "pi.ai.tokens").map((measurement) => [measurement.attributes.kind, measurement.value]),
    [["input", 120], ["output", 7], ["cache_read", 4], ["cache_write", 2]],
  );
  assert.deepEqual(measurementsNamed(telemetry, "pi.ai.cost").map((measurement) => measurement.value), [0.27]);
  assert.equal(measurementsNamed(telemetry, "pi.ai.first_chunk.duration").length, 1);
});

// The core labels each request it prepares (request-labels.ts) on the span Durable hands the model call; the wrapper
// copies the labels onto the request span, and the role onto the metrics, so Main's and an Executor's requests and each
// Ticket's are told apart without joining responses to conversations.
test("a request the core labelled carries its role, conversation and Ticket; the metrics carry the role only", async () => {
  const models = withRequestTelemetry(scripted({ ...fauxAssistantMessage("hi"), usage }));
  const telemetry = new InMemoryTelemetryContext();
  await telemetry.startSpan({ name: "pi.durable.phase" }, (phase: TelemetrySpan) => {
    labelRequest(phase, { "pivot.role": "executor", "pivot.conversation": 7, "pivot.ticket": "abc123" });
    return models.streamSimple(models.getModel("stub", "stub-1") as Model<Api>, context, { telemetry: phase }).result();
  });
  const [request] = await settledSpans(telemetry, REQUEST_SPAN, 1);
  assert.equal(request!.attributes["pivot.role"], "executor");
  assert.equal(request!.attributes["pivot.conversation"], 7);
  assert.equal(request!.attributes["pivot.ticket"], "abc123");
  assert.equal(request!.attributes.role, "executor");
  for (const [name, count] of [["pi.ai.request.duration", 1], ["pi.ai.first_chunk.duration", 1], ["pi.ai.tokens", 4], ["pi.ai.cost", 1]] as const) {
    assert.equal(measurementsNamed(telemetry, name).length, count, name);
    for (const measurement of measurementsNamed(telemetry, name)) {
      assert.equal(measurement.attributes["pivot.conversation"], undefined, `${name} has no per-conversation series`);
      assert.equal(measurement.attributes.role, "executor", name);
      assert.equal(measurement.attributes["pivot.ticket"], undefined, `${name} has no per-Ticket series`);
    }
  }
});

test("the shipped ModelRuntime records exactly one pi.ai.request span per call, carrying what the provider reported", async () => {
  const { models, faux, model } = await shipped();
  faux.setResponses([fauxAssistantMessage("hi", { responseId: "resp-1" })]);
  const telemetry = new InMemoryTelemetryContext();

  const message = await telemetry.startSpan({ name: "pi.durable.phase", attributes: { phase: "request" } }, (phase: TelemetrySpan) =>
    models.streamSimple(model, context, { telemetry: phase, reasoning: "medium" }).result(),
  );

  assert.equal(message.stopReason, "stop");
  const requests = await settledSpans(telemetry, REQUEST_SPAN, 1);
  const [request] = requests;
  assert.equal(request!.parentId, phaseOf(telemetry).id, "nested under the generation's phase span");
  // The provider's own numbers reach the span: the span reports the terminal message, not a second estimate.
  assert.deepEqual(
    { ...request!.attributes },
    {
      provider: "faux-main",
      model: "m1",
      api: "faux-main",
      reasoning: "medium",
      stop: message.stopReason,
      "usage.input": message.usage.input,
      "usage.output": message.usage.output,
      "usage.cache_read": message.usage.cacheRead,
      "usage.cache_write": message.usage.cacheWrite,
      "cost.total": message.usage.cost.total,
      "response.id": message.responseId,
    },
  );
  assert.deepEqual(measurementsNamed(telemetry, "pi.ai.cost").map((measurement) => measurement.value), [message.usage.cost.total]);
});

test("a provider error ends the span with provider_error and the reported usage", async () => {
  const { models, faux, model } = await shipped();
  faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage: "quota exhausted".repeat(100) })]);
  const telemetry = new InMemoryTelemetryContext();

  const message = await telemetry.startSpan({ name: "pi.durable.phase" }, (phase: TelemetrySpan) => models.completeSimple(model, context, { telemetry: phase }));
  assert.equal(message.stopReason, "error");
  const [request] = await settledSpans(telemetry, REQUEST_SPAN, 1);
  assert.equal(request!.attributes.stop, "error");
  assert.deepEqual(request!.status, { status: "error", error: { name: "provider_error", message: "quota exhausted".repeat(100).slice(0, 500) } });
  assert.equal(measurementsNamed(telemetry, "pi.ai.request.duration")[0]?.attributes.stop, "error");
});

test("a deferred poll is a pi.ai.poll span, and a poll that has not answered adds no tokens or cost", async () => {
  const { models, faux, model } = await shipped({ deferred: { pendingFetches: 1 } });
  faux.setResponses([{ ...fauxAssistantMessage("done", { responseId: "resp-2" }), usage }]);
  const telemetry = new InMemoryTelemetryContext();

  const opened = await telemetry.startSpan({ name: "pi.durable.phase", attributes: { phase: "poll" } }, async (phase: TelemetrySpan) => {
    const submitted = await models.streamSimple(model, context, { telemetry: phase, deferred: true }).result();
    assert.equal(submitted.stopReason, "deferred");
    assert.ok(submitted.deferred, "the provider returned a durable handle");
    const pending = await models.fetchDeferred(model, submitted.deferred, { telemetry: phase });
    const final = await models.fetchDeferred(model, submitted.deferred, { telemetry: phase });
    return { submitted, pending, final };
  });

  assert.equal(opened.submitted.stopReason, "deferred");
  assert.equal(opened.pending.stopReason, "deferred", "the first poll still has nothing to report");
  assert.equal(opened.final.stopReason, "stop");
  const requests = await settledSpans(telemetry, REQUEST_SPAN, 1);
  const polls = await settledSpans(telemetry, POLL_SPAN, 2);
  assert.deepEqual(polls.map((poll) => poll.attributes.stop), ["deferred", "stop"]);
  for (const span of [...requests, ...polls]) assert.equal(span.parentId, phaseOf(telemetry).id);
  // Token and cost counters skip a poll that has not produced the answer: the request and the answered poll only.
  assert.equal(measurementsNamed(telemetry, "pi.ai.cost").length, 2);
  assert.equal(measurementsNamed(telemetry, "pi.ai.tokens").length, 8);
  const path = join(dir, "poll.sqlite");
  const at = Date.now();
  let now = at;
  const recorded = await openTelemetry(path, 31, () => now);
  try {
    await recorded.rollUp();
    const db = new DatabaseSync(path);
    const add = db.prepare("INSERT INTO telemetry_metrics (interval_ms, series_key, name, kind, attributes, count, sum) VALUES (?, ?, ?, 'counter', ?, 1, ?)");
    for (const [i, metric] of telemetry.getMetrics().entries()) {
      add.run(at, String(i), metric.name, JSON.stringify(metric.attributes), metric.value);
    }
    db.close();
    const [row] = (await recorded.usage.models(7)).items;
    assert.equal(row?.calls, 3);
    assert.ok(opened.final.usage.input > 0);
    assert.equal(row?.input, opened.submitted.usage.input + opened.final.usage.input);
    assert.equal(row?.output, opened.submitted.usage.output + opened.final.usage.output);
    assert.equal(row?.cost, opened.submitted.usage.cost.total + opened.final.usage.cost.total);
    now += 86_400_000;
    await recorded.rollUp();
    assert.deepEqual((await recorded.usage.models(7)).items, [row]);
  } finally {
    await recorded.close();
  }
});

test("a runtime that already opens a request span is left alone, so a request is never counted twice", async () => {
  // pi-ai's own Models (the shape the e2e kit builds) opens `pi.ai.request` itself. The guard is the release list; on a
  // version outside it the wrapper is the identity, which is what a fixed `ModelRuntime` gets.
  const faux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "m1" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([{ ...fauxAssistantMessage("hi", { responseId: "resp-3" }), usage }]);
  assert.equal(withRequestTelemetry(models, "9.9.9"), models);
  const choice = { provider: "faux-main", model: "m1" };
  const host = await buildModels({ path: "settings.json", models: { main: choice, executor: choice } }, models);
  assert.equal(host.models, models);
  const telemetry = new InMemoryTelemetryContext();
  const model = faux.getModel("m1")!;

  await telemetry.startSpan({ name: "pi.durable.phase" }, (phase: TelemetrySpan) => host.models.streamSimple(model, context, { telemetry: phase }).result());
  const requests = await settledSpans(telemetry, REQUEST_SPAN, 1);
  assert.equal(requests.length, 1, "pi-ai's own span, once");
  assert.equal(measurementsNamed(telemetry, "pi.ai.tokens").length, 4, "pi-ai's own counters, once");
});

test("the shipped runtime still needs the wrapper: over ModelRuntime alone a model call records nothing", async () => {
  // The regression's cause, pinned. When an upgrade makes this fail, `ModelRuntime` passes pi-ai's observer and this
  // wrapper is deleted (with its entry in the release list); until then, this is why the wrapper exists.
  const { runtime, faux, model } = await shipped();
  faux.setResponses([fauxAssistantMessage("hi")]);
  const telemetry = new InMemoryTelemetryContext();
  await telemetry.startSpan({ name: "pi.durable.phase" }, (phase: TelemetrySpan) => runtime.streamSimple(model, context, { telemetry: phase }).result());
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(spansNamed(telemetry, REQUEST_SPAN), []);
  assert.deepEqual(measurementsNamed(telemetry, "pi.ai.tokens"), []);
});
