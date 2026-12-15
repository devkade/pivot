import { AI_TELEMETRY_SCHEMA, lazyStream, type Api, type AssistantMessage, type AssistantMessageEventStream, type Context, type DeferredHandle, type LazyStreamObserver, type Model, type Models } from "@earendil-works/pi-ai";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { requestLabelsOf } from "@pivot/core";
import { CACHE_WARM_SPAN, isCacheWarm } from "./cache-keeper.ts";
import { NOOP_TELEMETRY_CONTEXT, NOOP_TELEMETRY_METRICS, type SpanAttributes, type TelemetryMetrics, type TelemetrySpan } from "@earendil-works/pi-telemetry";

// pi-ai's own `Models.streamSimple` wraps each request in `pi.ai.request` (and each deferred poll in `pi.ai.poll`) and
// records `pi.ai.request.duration`, `pi.ai.first_chunk.duration`, `pi.ai.tokens` and `pi.ai.cost` from the terminal
// message. pi-coding-agent's `ModelRuntime.streamSimple` calls `lazyStream(model, setup, undefined, signal)` instead: the
// observer is missing, so a Pivot that hands Durable a `ModelRuntime` records no model request at all, while Durable's
// own `pi.durable.phase` spans still arrive. This module supplies the observer over pi-ai's public stream hook and the
// public telemetry context, the smallest fix that does not fork pi. `pi.ai.block` events (the size of each content block)
// are not reproduced: they describe shape, not the load and cost these numbers exist for.
export const REQUEST_SPAN = "pi.ai.request";
export const POLL_SPAN = "pi.ai.poll";

// pi-coding-agent releases whose `ModelRuntime` opens no request span. On anything else the wrapper steps aside, so a
// runtime that starts passing pi-ai's observer cannot produce two spans per request. `model-telemetry.test.ts` runs over the
// real `ModelRuntime` and fails on an upgrade that changes this answer, which is when this list (or the wrapper) goes.
const UNOBSERVED_RUNTIMES: readonly string[] = ["1.10.0"];

// Settings validation can pass the already adapted runtime back through buildModels.
const observed = new WeakSet<Models>();

interface RequestOptions {
  readonly telemetry?: TelemetrySpan;
  readonly reasoning?: unknown;
}

interface RequestCall {
  readonly model: Model<Api>;
  readonly telemetry: TelemetrySpan | undefined;
  readonly reasoning: unknown;
  readonly poll: boolean;
  // A one-token cache warm (#545, cache-keeper.ts): its spend is a request's spend, its record is not a request's.
  readonly warm: boolean;
}

type ChatStream = (model: Model<Api>, context: Context, options?: RequestOptions) => AssistantMessageEventStream;
type ChatComplete = (model: Model<Api>, context: Context, options?: RequestOptions) => Promise<AssistantMessage>;
type DeferredStream = (model: Model<Api>, handle: DeferredHandle, options?: RequestOptions) => AssistantMessageEventStream;
type DeferredComplete = (model: Model<Api>, handle: DeferredHandle, options?: RequestOptions) => Promise<AssistantMessage>;

// Who the request is for (request-labels.ts): the role labels the metrics too (two values); the Ticket and conversation
// only the span, since one value per Ticket would make a series per Ticket.
function identityOf(call: RequestCall): { readonly identity: SpanAttributes; readonly labels: SpanAttributes | undefined } {
  const labels = requestLabelsOf(call.telemetry);
  return { identity: { provider: call.model.provider, model: call.model.id, ...(labels === undefined ? {} : { role: labels["pivot.role"] }) }, labels };
}

// One span per request, opened on the caller's telemetry context (Durable hands the run's `pi.durable.phase` span in)
// and settled by the terminal message. `startSpan` is asynchronous, so the span is opened without awaiting it, exactly
// as pi-ai does: the stream is returned synchronously and the settle promise ends the span when the answer arrives.
function observation(call: RequestCall): { readonly observer: LazyStreamObserver; settle(message: AssistantMessage | undefined, failure?: unknown): void } {
  const started = performance.now();
  const telemetry = call.telemetry ?? NOOP_TELEMETRY_CONTEXT;
  const metrics: TelemetryMetrics = telemetry.metrics ?? NOOP_TELEMETRY_METRICS;
  const { identity, labels } = identityOf(call);
  const duration = metrics.histogram("pi.ai.request.duration", AI_TELEMETRY_SCHEMA.metrics["pi.ai.request.duration"]);
  const firstChunk = metrics.histogram("pi.ai.first_chunk.duration", AI_TELEMETRY_SCHEMA.metrics["pi.ai.first_chunk.duration"]);
  const tokens = metrics.counter("pi.ai.tokens", AI_TELEMETRY_SCHEMA.metrics["pi.ai.tokens"]);
  const cost = metrics.counter("pi.ai.cost", AI_TELEMETRY_SCHEMA.metrics["pi.ai.cost"]);
  let span: TelemetrySpan | undefined;
  let first = true;
  let finish = (): void => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  void telemetry.startSpan(
    {
      // A warm is named apart so no reader counts it as a real request; its labels are the request's, so its spend lands
      // on the same role, conversation and Ticket.
      name: call.warm ? CACHE_WARM_SPAN : call.poll ? POLL_SPAN : REQUEST_SPAN,
      attributes: { ...identity, ...labels, api: call.model.api, ...(typeof call.reasoning === "string" ? { reasoning: call.reasoning } : {}) },
    },
    async (opened) => {
      span = opened;
      await finished;
    },
  );

  const settle = (message: AssistantMessage | undefined, failure?: unknown): void => {
    if (message !== undefined) {
      span?.setAttributes({
        stop: message.stopReason,
        "usage.input": message.usage.input,
        "usage.output": message.usage.output,
        "usage.cache_read": message.usage.cacheRead,
        "usage.cache_write": message.usage.cacheWrite,
        "cost.total": message.usage.cost.total,
        "response.id": message.responseId,
      });
      if (message.stopReason === "error") {
        span?.setStatus({ status: "error", error: { name: "provider_error", message: (message.errorMessage ?? "").slice(0, 500) } });
      }
      // Duration and time to the first chunk describe a real request; a warm's one-token replay does not belong in them.
      if (!call.warm) duration.record(performance.now() - started, { ...identity, stop: message.stopReason }, span);
      // A poll that has not produced the answer yet reports no usage, as pi-ai's counters do.
      if (!call.poll || (message.stopReason !== "pending" && message.stopReason !== "deferred")) {
        tokens.add(message.usage.input, { ...identity, kind: "input" });
        tokens.add(message.usage.output, { ...identity, kind: "output" });
        tokens.add(message.usage.cacheRead, { ...identity, kind: "cache_read" });
        tokens.add(message.usage.cacheWrite, { ...identity, kind: "cache_write" });
        cost.add(message.usage.cost.total, identity);
      }
    } else if (failure !== undefined) {
      const text = failure instanceof Error ? failure.message : String(failure);
      span?.setStatus({ status: "error", error: { name: "provider_error", message: text.slice(0, 500) } });
      if (!call.warm) duration.record(performance.now() - started, { ...identity, stop: "error" }, span);
    }
    finish();
  };

  return {
    settle,
    observer: {
      onEvent() {
        if (!first || call.warm) return;
        first = false;
        span?.addEvent("pi.ai.first_chunk");
        firstChunk.record(performance.now() - started, identity, span);
      },
      onResult(message) {
        settle(message);
      },
    },
  };
}

function observedStream(call: RequestCall, run: () => AssistantMessageEventStream): AssistantMessageEventStream {
  const { observer } = observation(call);
  // `lazyStream` forwards the provider's events unchanged and calls the observer on each, so a caller sees the same
  // stream it would without the wrapper; a setup failure still arrives as an error message.
  return lazyStream(call.model, async () => run(), observer);
}

async function observedResult(call: RequestCall, run: () => Promise<AssistantMessage>): Promise<AssistantMessage> {
  const { settle } = observation(call);
  try {
    const message = await run();
    settle(message);
    return message;
  } catch (error) {
    settle(undefined, error);
    throw error;
  }
}

// The `Models` Pivot hands Durable, with the request telemetry `ModelRuntime` leaves out. Every other method, including
// `getModel`/`getAuth`/`getProviders` and `cancelDeferred` (which pi-ai does not span), goes to the target untouched.
// `version` is a value so a test can pin both sides of the guard without an upgrade.
export function withRequestTelemetry(models: Models, version: string = VERSION): Models {
  if (!UNOBSERVED_RUNTIMES.includes(version) || observed.has(models)) return models;
  const wrapped = new Proxy(models, {
    get(target, property) {
      const call = (model: Model<Api>, options: RequestOptions | undefined, poll: boolean): RequestCall => ({
        model,
        telemetry: options?.telemetry,
        reasoning: options?.reasoning,
        poll,
        warm: isCacheWarm(options),
      });
      switch (property) {
        case "stream":
          return (model: Model<Api>, context: Context, options?: RequestOptions) =>
            observedStream(call(model, options, false), () => (target.stream as unknown as ChatStream)(model, context, options));
        case "complete":
          return (model: Model<Api>, context: Context, options?: RequestOptions) =>
            observedResult(call(model, options, false), () => (target.complete as unknown as ChatComplete)(model, context, options));
        case "streamSimple":
          return (model: Model<Api>, context: Context, options?: RequestOptions) =>
            observedStream(call(model, options, false), () => (target.streamSimple as unknown as ChatStream)(model, context, options));
        case "completeSimple":
          return (model: Model<Api>, context: Context, options?: RequestOptions) =>
            observedResult(call(model, options, false), () => (target.completeSimple as unknown as ChatComplete)(model, context, options));
        case "streamDeferred":
          return (model: Model<Api>, handle: DeferredHandle, options?: RequestOptions) =>
            observedStream(call(model, options, true), () => (target.streamDeferred as unknown as DeferredStream)(model, handle, options));
        case "fetchDeferred":
          return (model: Model<Api>, handle: DeferredHandle, options?: RequestOptions) =>
            observedResult(call(model, options, true), () => (target.fetchDeferred as unknown as DeferredComplete)(model, handle, options));
        default: {
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
      }
    },
  });
  observed.add(wrapped);
  return wrapped;
}
