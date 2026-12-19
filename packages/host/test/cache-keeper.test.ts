// #545: prompt cache warming. Off, the model path is the one it was; on, a warm request repeats a tool-call response's
// payload (apart from the output cap), never while a provider is limited, never for an ended run, and its spend is a
// warm span that the usage report lists apart.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type Models,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext, type RecordedTelemetryMeasurement, type RecordedTelemetrySpan, type TelemetrySpan } from "@earendil-works/pi-telemetry";
import { createProviderGate, withProviderGate, type ProviderGateTimings } from "@pivot/core";
import { labelRequest } from "@pivot/core/testing";
import { CACHE_WARM_SPAN, armCacheKeeper, createCacheKeeper, payloadIdentityOf, type CacheTimer } from "../src/cache-keeper.ts";
import { REQUEST_SPAN, withRequestTelemetry } from "../src/model-telemetry.ts";

const MODEL = {
  id: "opus-5-5",
  name: "opus-5-5",
  api: "anthropic-messages" as Api,
  provider: "mock-provider",
  baseUrl: "http://localhost",
  reasoning: true,
  input: ["text"],
  cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  contextWindow: 1_000_000,
  maxTokens: 128_000,
  promptCache: { short: 300 },
  compat: { forceAdaptiveThinking: true },
} as Model<Api>;

const timings: ProviderGateTimings = { baseDelayMs: 1_000, maxDelayMs: 8_000, maxHintWaitMs: 60_000, maxWaits: 3, refuseForMs: 300_000, releaseSpacingMs: 500 };

const USAGE = {
  input: 40,
  output: 30,
  cacheRead: 1_000,
  cacheWrite: 200_000,
  totalTokens: 201_070,
  cost: { input: 0.00016, output: 0.0006, cacheRead: 0.0002, cacheWrite: 1, total: 1.001 },
};
const WARM_USAGE = {
  input: 0,
  output: 1,
  cacheRead: 200_040,
  cacheWrite: 0,
  totalTokens: 200_041,
  cost: { input: 0, output: 0.00002, cacheRead: 0.040008, cacheWrite: 0, total: 0.040028 },
};

function reply(stopReason: AssistantMessage["stopReason"], usage = USAGE, responseId = "resp"): AssistantMessage {
  return {
    role: "assistant",
    content: stopReason === "toolUse" ? [{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "pnpm run check" } }] : [{ type: "text", text: "done" }],
    api: MODEL.api,
    provider: MODEL.provider,
    model: MODEL.id,
    usage,
    stopReason,
    timestamp: 0,
    responseId,
  };
}

const context: Context = { messages: [{ role: "user", content: "go", timestamp: 1 }] };

// A manual clock: a timer fires only when the test advances it, and microtasks settle after.
function manualClock(start = 1_000_000) {
  let time = start;
  const timers: { at: number; callback: () => void; cancelled: boolean }[] = [];
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  return {
    now: () => time,
    setTimer(callback: () => void, ms: number): CacheTimer {
      const timer = { at: time + ms, callback, cancelled: false };
      timers.push(timer);
      return {
        cancel() {
          timer.cancelled = true;
        },
      };
    },
    async advance(ms: number): Promise<void> {
      time += ms;
      for (const timer of [...timers]) {
        if (timer.cancelled || timer.at > time) continue;
        timer.cancelled = true;
        timer.callback();
      }
      await flush();
      await flush();
    },
    pending: () => timers.filter((timer) => !timer.cancelled).length,
  };
}

// The inner models below the gate: one scripted answer per call, and the payload the provider would send, built the way
// pi-ai builds it (the output cap from the request options) and handed to `onPayload` first, as every pi-ai adapter does.
function providerModels(answers: (AssistantMessage | Promise<AssistantMessage>)[], options: { payload?: boolean } = {}) {
  const payloads: { payload: Record<string, unknown>; sent: boolean; warm: boolean }[] = [];
  const models = {
    streamSimple(model: Model<Api>, ctx: Context, streamOptions?: SimpleStreamOptions): AssistantMessageEventStream {
      const stream = createAssistantMessageEventStream();
      const payload = {
        model: model.id,
        system: "system prompt",
        tools: [{ name: "bash" }],
        messages: (ctx as { messages: unknown }).messages,
        stream: true,
        max_tokens: streamOptions?.maxTokens ?? model.maxTokens,
      };
      const record: { payload: Record<string, unknown>; sent: boolean; warm: boolean } = { payload, sent: false, warm: streamOptions?.maxTokens === 1 };
      payloads.push(record);
      void (async () => {
        try {
          if (options.payload !== false) {
            const next = await streamOptions?.onPayload?.(payload, model);
            if (next !== undefined) record.payload = next as Record<string, unknown>;
          }
          record.sent = true;
          const answer = (await answers.shift()) ?? reply("stop");
          if (answer.stopReason === "error" || answer.stopReason === "aborted") {
            stream.push({ type: "error", reason: answer.stopReason === "aborted" ? "aborted" : "error", error: answer });
            stream.end(answer);
            return;
          }
          stream.push({ type: "done", reason: answer.stopReason === "toolUse" ? "toolUse" : "stop", message: answer });
          stream.end(answer);
        } catch (error) {
          const failed: AssistantMessage = { ...reply("error"), errorMessage: error instanceof Error ? error.message : String(error) };
          stream.push({ type: "error", reason: "error", error: failed });
          stream.end(failed);
        }
      })();
      return stream;
    },
    completeSimple: async () => reply("stop"),
  } as unknown as Models;
  return { models, payloads };
}

function labelled(role: "main" | "executor", conversation: number, ticketId?: string): TelemetrySpan {
  const telemetry = {} as TelemetrySpan;
  labelRequest(telemetry, { "pivot.role": role, "pivot.conversation": conversation, ...(ticketId === undefined ? {} : { "pivot.ticket": ticketId }) });
  return telemetry;
}

function keeperOn(inner: Models, clock: ReturnType<typeof manualClock>, gateTimings: ProviderGateTimings = timings) {
  const gate = createProviderGate({ timings: gateTimings, now: clock.now, sleep: () => Promise.resolve(true) });
  const keeper = createCacheKeeper({ gate, inner, now: clock.now, setTimer: clock.setTimer });
  return { gate, keeper, models: keeper.wrap(withProviderGate(inner, gate)) };
}

function spansNamed(telemetry: InMemoryTelemetryContext, name: string): RecordedTelemetrySpan[] {
  return telemetry.getSpans().filter((span) => span.name === name);
}
function measurementsNamed(telemetry: InMemoryTelemetryContext, name: string): RecordedTelemetryMeasurement[] {
  return telemetry.getMetrics().filter((measurement) => measurement.name === name);
}
async function settledSpans(telemetry: InMemoryTelemetryContext, name: string, count: number): Promise<RecordedTelemetrySpan[]> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const spans = spansNamed(telemetry, name);
    if (spans.length === count && spans.every((span) => span.settled)) return spans;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return assert.fail(`expected ${count} settled ${name} span(s), saw ${JSON.stringify(spansNamed(telemetry, name).map((span) => [span.name, span.settled]))}`);
}

test("off: armCacheKeeper hands the models and the gate timings on unchanged, so the model path is the one it was", () => {
  const inner = providerModels([]).models;
  for (const cacheKeeper of [undefined, false]) {
    const armed = armCacheKeeper({ models: inner, ...(cacheKeeper === undefined ? {} : { cacheKeeper }), providerGate: timings });
    assert.equal(armed.models, inner, "the host wraps nothing when the setting is off");
    assert.equal(armed.gate, undefined, "the core builds the gate from the host's timings, as before");
    assert.equal(armed.keeper, undefined);
  }
  const on = armCacheKeeper({ models: inner, cacheKeeper: true, providerGate: timings });
  assert.notEqual(on.models, inner, "on, the keeper wraps the gate around the models");
  assert.notEqual(on.gate, undefined, "on, the host builds the gate the keeper asks without waiting");
  on.keeper?.close();
});

test("on: a tool-call response is warmed at 90% of the cache lifetime, and the warm payload repeats the real one apart from max_tokens", async () => {
  const clock = manualClock();
  const { models, payloads } = providerModels([reply("toolUse"), reply("stop", WARM_USAGE, "warm-resp")]);
  const { keeper, models: wrapped } = keeperOn(models, clock);
  try {
    await wrapped.streamSimple(MODEL, context, { telemetry: labelled("executor", 2, "t1"), maxTokens: 8_000 }).result();
    assert.equal(payloads.length, 1, "one real request so far");
    assert.equal(clock.pending(), 1, "a warm is scheduled");

    await clock.advance(269_000);
    assert.equal(payloads.length, 1, "nothing is warmed before 90% of the 5-minute lifetime");
    await clock.advance(1_000);
    assert.equal(payloads.length, 2, "the warm went out at 270 s");
    const [real, warm] = payloads;
    assert.equal(warm?.warm, true);
    assert.equal(warm?.sent, true);
    assert.equal(warm?.payload.max_tokens, 1, "the replay asks for one output token");
    assert.equal(real?.payload.max_tokens, 8_000);
    assert.equal(payloadIdentityOf(warm?.payload), payloadIdentityOf(real?.payload), "the prefix and every cache marker are byte for byte the request's");
    assert.notDeepEqual(warm?.payload, real?.payload, "the output cap is the only difference");
    assert.equal(clock.pending(), 1, "a successful warm schedules the next replay");
  } finally {
    keeper.close();
  }
  assert.equal(clock.pending(), 0, "close cancels the next replay");
});

test("a tool-call response arriving after close cannot restart warming", async () => {
  const clock = manualClock();
  const response = Promise.withResolvers<AssistantMessage>();
  const { models, payloads } = providerModels([response.promise]);
  const { keeper, models: wrapped } = keeperOn(models, clock);
  const result = wrapped.streamSimple(MODEL, context, { telemetry: labelled("executor", 2, "t1") }).result();
  await clock.advance(0);
  assert.equal(payloads[0]?.sent, true);

  keeper.close();
  response.resolve(reply("toolUse"));
  assert.equal((await result).stopReason, "toolUse");
  const pending = clock.pending();
  await clock.advance(270_000);
  assert.deepEqual({ pending, calls: payloads.length }, { pending: 0, calls: 1 });
});

test("a run that ended, a final answer and a 1-hour cache are never warmed", async () => {
  const clock = manualClock();
  // A Ticket's period ended after its tool-call response: the ticket-finished event ends warming.
  const ended = providerModels([reply("toolUse"), reply("stop", WARM_USAGE)]);
  const first = keeperOn(ended.models, clock);
  await first.models.streamSimple(MODEL, context, { telemetry: labelled("executor", 2, "t1") }).result();
  assert.equal(clock.pending(), 1);
  first.keeper.ticketEnded("t1");
  assert.equal(clock.pending(), 0, "the finished Ticket's warm is dropped");
  await clock.advance(600_000);
  assert.equal(ended.payloads.length, 1, "nothing warms after the Ticket's run ended");

  // A final answer ends the run itself: no warm is even scheduled.
  const answered = providerModels([reply("stop")]);
  const second = keeperOn(answered.models, clock);
  await second.models.streamSimple(MODEL, context, { telemetry: labelled("executor", 3, "t2") }).result();
  assert.equal(clock.pending(), 0, "no timer for a response that ended the run");
  await clock.advance(600_000);
  assert.equal(answered.payloads.length, 1);

  // A request that asked for the one-hour cache (Main's, core main-cache.ts) is not warmed by a 5-minute cadence.
  const longCache = providerModels([reply("toolUse"), reply("stop", WARM_USAGE)]);
  const third = keeperOn(longCache.models, clock);
  await third.models
    .streamSimple(MODEL, context, {
      telemetry: labelled("main", 1),
      onPayload: (payload) => ({ payload: { ...(payload as Record<string, unknown>), system: [{ type: "text", text: "s", cache_control: { type: "ephemeral", ttl: "1h" } }] } }),
    })
    .result();
  assert.equal(clock.pending(), 0, "a 1h cache request schedules no warm");
  await clock.advance(600_000);
  assert.equal(longCache.payloads.length, 1);
  for (const each of [first.keeper, second.keeper, third.keeper]) each.close();
});

test("a changed payload, or a payload that was never observed, sends no warm and spends nothing", async () => {
  const clock = manualClock();
  // The provider observes the payload; then the conversation's context changes before the warm would fire.
  const changed = providerModels([reply("toolUse"), reply("stop", WARM_USAGE)]);
  const { keeper, models } = keeperOn(changed.models, clock);
  await models.streamSimple(MODEL, context, { telemetry: labelled("executor", 2, "t1") }).result();
  (context.messages as unknown[]).push({ role: "user", content: "a new turn arrived", timestamp: 2 });
  await clock.advance(270_000);
  assert.equal(changed.payloads.length, 2, "the warm was attempted");
  assert.equal(changed.payloads[1]?.sent, false, "and failed before the provider was called: no request, no spend");
  await clock.advance(600_000);
  assert.equal(changed.payloads.length, 2, "a payload that changed ends warming");
  keeper.close();

  // A provider that never calls onPayload: nothing was observed, so nothing is warmed.
  const quietClock = manualClock();
  const unobserved = providerModels([reply("toolUse"), reply("stop", WARM_USAGE)], { payload: false });
  const second = keeperOn(unobserved.models, quietClock);
  await second.models.streamSimple(MODEL, context, { telemetry: labelled("executor", 4, "t3") }).result();
  await quietClock.advance(600_000);
  assert.equal(unobserved.payloads.length, 1, "an unobserved payload is never warmed");
  second.keeper.close();
});

test("a limited provider is never pinged: the warm does not wait, and a real request still follows the gate", async () => {
  const clock = manualClock();
  const { models, payloads } = providerModels([reply("toolUse"), reply("stop", WARM_USAGE)]);
  const { gate, keeper, models: wrapped } = keeperOn(models, clock);
  await wrapped.streamSimple(MODEL, context, { telemetry: labelled("executor", 2, "t1") }).result();
  // The gate settles the request's lease a tick after the stream's result (gatedStream), then another request's limit
  // closes the provider's window.
  await new Promise((resolve) => setImmediate(resolve));
  gate.refuse("mock-provider", clock.now() + 600_000);
  await clock.advance(270_000);
  assert.equal(payloads.length, 1, "no warm while the provider is limited");
  assert.equal(clock.pending(), 0, "the warm gave up instead of waiting for the window");
  // A real request while the gate is closed is refused by the gate at once, as before.
  const refused = await wrapped.streamSimple(MODEL, context, { telemetry: labelled("executor", 5, "t2") }).result();
  assert.equal(refused.stopReason, "error");
  assert.match(refused.errorMessage ?? "", /rate-limited/);
  assert.equal(payloads.length, 1, "the gate refused the real request before the provider saw it");
  keeper.close();
});

test("other tickets keep warming when one ends", async () => {
  const clock = manualClock();
  const { models, payloads } = providerModels([reply("toolUse"), reply("toolUse"), reply("stop", WARM_USAGE), reply("stop", WARM_USAGE)]);
  const { keeper, models: wrapped } = keeperOn(models, clock);
  await wrapped.streamSimple(MODEL, context, { telemetry: labelled("executor", 2, "t1") }).result();
  await wrapped.streamSimple(MODEL, context, { telemetry: labelled("executor", 3, "t2") }).result();
  keeper.ticketEnded("t1");
  await clock.advance(270_000);
  assert.equal(payloads.length, 3, "only the live Ticket's conversation warmed");
  assert.equal(payloads[2]?.warm, true);
  keeper.close();
});

test("the warm's spend is a warm span: counted as cost, never as a real request", async () => {
  const clock = manualClock();
  const telemetry = new InMemoryTelemetryContext();
  const inner = withRequestTelemetry(providerModels([reply("toolUse"), reply("stop", WARM_USAGE, "warm-1")]).models);
  const keeper = createCacheKeeper({ gate: createProviderGate({ timings, now: clock.now }), inner, now: clock.now, setTimer: clock.setTimer });
  const models = keeper.wrap(inner);
  try {
    await telemetry.startSpan({ name: "pi.durable.phase" }, async (phase) => {
      labelRequest(phase, { "pivot.role": "executor", "pivot.conversation": 2, "pivot.ticket": "t1" });
      await models.streamSimple(MODEL, context, { telemetry: phase }).result();
      await clock.advance(270_000);
    });
    const [request] = await settledSpans(telemetry, REQUEST_SPAN, 1);
    const [warm] = await settledSpans(telemetry, CACHE_WARM_SPAN, 1);
    assert.equal(request!.name, REQUEST_SPAN, "the real request keeps its own span");
    assert.equal(warm!.name, CACHE_WARM_SPAN, "the warm is named apart");
    assert.equal(warm!.attributes["cost.total"], 0.040028, "the warm's cost is recorded");
    assert.equal(warm!.attributes["usage.cache_read"], 200_040);
    assert.equal(warm!.attributes.stop, "stop");
    // Real requests only in the duration and time-to-first-chunk series; the warm's spend stays in the cost counter.
    assert.equal(measurementsNamed(telemetry, "pi.ai.request.duration").length, 1);
    assert.equal(measurementsNamed(telemetry, "pi.ai.first_chunk.duration").length, 1);
    assert.deepEqual(
      measurementsNamed(telemetry, "pi.ai.cost").map((measurement) => measurement.value),
      [USAGE.cost.total, WARM_USAGE.cost.total],
      "the warm's cost is in the cost counter with the request's",
    );
    assert.equal(warm!.events.length, 0, "a one-token warm is not timed to its first chunk");
  } finally {
    keeper.close();
  }
});
