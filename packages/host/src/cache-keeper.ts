// Prompt cache warming (#545): keep a live run's prompt cache entry from going cold while its tool call runs.
//
// Measured on this instance's snapshot (2026-12-15, `.scratch` of #545): an Executor on a five-minute-cache model
// (Anthropic Opus 5.5, 2026-11-30..12-10) wrote 100k+ tokens to the cache 80 times, $90.87; 78 of them followed a gap over
// the five-minute lifetime ($87.55), and 59 of those followed a tool call that ran until the next request (`bash`, 9.0
// min on average). A one-token replay at 90% of the lifetime would have sent 104 warm requests for $4.26 and turned
// $59.64 of cache writes into cache reads: $55.38 net. The cold writes that followed an ENDED run (19, $25.94) or an
// idle Main conversation (46, $128.48) are exactly what warming must not touch, so the keeper warms only between a
// tool-call response and the next request of the same run, and stops when the run ends.
//
// Where it sits (#545 wrapper order, inside out: payload observation → request shaping → timing → provider limit gate →
// keeper). The host builds the gate itself, wraps the models with `withProviderGate`, and wraps that with this keeper;
// the core keeps the gate it is handed and adds only its notice listener (core provider-limit.ts). A real request takes
// the whole chain. A warm request never enters the gate: the keeper asks the gate without waiting (`tryBegin`) and sends
// the replay to the models below the gate only when the window is open right now, so a limited provider never sees a
// ping and nobody waits behind one.
//
// The replay repeats the real request's context and options with a one-token output cap (pi-ai's
// getCacheWarmingRequestOptions) and is guarded at the last moment: the final provider payload (after Durable's
// `beforeProviderRequest` hooks) is fingerprinted on the real request, and the warm's own payload must fingerprint the
// same, apart from the output-cap fields. Anything else — no observed payload, a changed payload, another prefix — sends
// nothing and spends nothing. The economics are pi-ai's own (`evaluateCacheWarming`, `getPromptCacheTtlMs`,
// `getCacheWarmingDelayMs`, `isCacheWarmingReplayable`) so the numbers follow pi's catalogue rather than a second copy.
import {
  evaluateCacheWarming,
  getCacheWarmingDelayMs,
  getCacheWarmingRequestOptions,
  getPromptCacheTtlMs,
  isCacheWarmingReplayable,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type Models,
  type ProviderResponse,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { createProviderGate, failureKindOf, limitKindOf, requestLabelsOf, retryAfterOf, withProviderGate, type ProviderGate, type ProviderGateTimings, type RequestLabels } from "@pivot/core";

/** The span a warm request records: labeled like a request, counted as spend, not as a real request. */
export const CACHE_WARM_SPAN = "pi.ai.cache_warm";

// Marks the options object of a warm request, so the request telemetry (model-telemetry.ts) records it apart. A symbol
// survives the spreads between the keeper and the provider, and no adapter reads it.
const CACHE_WARM_FLAG = Symbol.for("pivot.cacheWarm");

/** The options a warm request carries: the real request's, capped at one output token, marked as a warm. */
type WarmOptions = SimpleStreamOptions & { readonly [CACHE_WARM_FLAG]?: boolean };

/** Whether these request options are a cache warm rather than a real request. */
export function isCacheWarm(options: unknown): boolean {
  return typeof options === "object" && options !== null && (options as Record<symbol, unknown>)[CACHE_WARM_FLAG] === true;
}

/**
 * How long after the real response a conversation may still be warmed: 30 minutes (`CACHE_WARMING_MAX_IDLE_AGE_MS`-like
 * bound of the issue, #545). Past it the keeper drops the timer rather than warming a conversation the person left.
 */
export const CACHE_KEEPER_MAX_AGE_MS = 30 * 60_000;

// The fields an adapter's payload carries the output cap in; the warm request changes only these (maxTokens → 1). Each
// API names it differently, and two nest it under a config block.
const OUTPUT_CAP_FIELDS = ["max_tokens", "max_completion_tokens", "max_output_tokens", "maxOutputTokens", "max_new_tokens", "maxNewTokens"] as const;
const OUTPUT_CAP_PARENTS = ["generationConfig", "inferenceConfig", "generation_config"] as const;

/**
 * The identity of one provider payload without its output-cap fields: two requests whose payloads fingerprint the same
 * carry the same prompt prefix and cache markers byte for byte. Undefined when the payload is not an object (nothing
 * was observed).
 */
export function payloadIdentityOf(payload: unknown): string | undefined {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const plain: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  for (const field of OUTPUT_CAP_FIELDS) delete plain[field];
  for (const parent of OUTPUT_CAP_PARENTS) {
    const nested = plain[parent];
    if (nested === null || typeof nested !== "object" || Array.isArray(nested)) continue;
    const copy: Record<string, unknown> = { ...(nested as Record<string, unknown>) };
    for (const field of OUTPUT_CAP_FIELDS) delete copy[field];
    plain[parent] = copy;
  }
  return JSON.stringify(plain);
}

// A request that asks for the one-hour cache is never warmed: warming refills on a five-minute cadence, which a 1h
// entry does not need, and the issue excludes it. Main's requests ask for it in the payload (core main-cache.ts).
function asksForLongCache(payload: unknown, options: SimpleStreamOptions | undefined): boolean {
  if (options?.cacheRetention === "long") return true;
  return typeof payload === "object" && payload !== null && JSON.stringify(payload).includes('"ttl":"1h"');
}

/** A scheduled or in-flight warm of one conversation. Replaced wholesale by the conversation's next real response. */
interface WarmRun {
  readonly key: string;
  readonly labels: RequestLabels;
  readonly model: Model<Api>;
  readonly context: Context;
  readonly options: SimpleStreamOptions;
  /** The real request's payload identity: the warm's payload must match it apart from the output cap. */
  readonly identity: string;
  readonly promptTokens: number;
  readonly ttlMs: number;
  readonly delayMs: number;
  readonly startedAt: number;
  nextWarmAt: number;
  refreshDeadlineAt: number;
  timer: CacheTimer | undefined;
  readonly controller: AbortController;
}

/** One armed warm timer; `cancel` drops it so a stale run never fires. */
export interface CacheTimer {
  cancel(): void;
}

/** The keeper's two timings, overridden by tests so a warm fires in milliseconds. */
export interface CacheKeeperTimings {
  /** Over 90% of the cache lifetime, which is what a 5-minute TTL gives (270 s). Tests make the warm fire at once. */
  readonly warmDelayMs?: number;
  /** Over CACHE_KEEPER_MAX_AGE_MS. */
  readonly maxAgeMs?: number;
}

/** What the keeper reads at each warm: the gate, the models below it, and the clock and timers. */
export interface CacheKeeperInput {
  /** The shared per-provider gate (#543): the keeper asks it without waiting and reports each warm's outcome to it. */
  readonly gate: ProviderGate;
  /** The models below the gate; a warm request goes there after the keeper holds the gate's lease for it. */
  readonly inner: Models | (() => Models);
  readonly timings?: CacheKeeperTimings;
  /** Injected clock and timers for tests. */
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => CacheTimer;
}

/** One open host's keeper: wraps the models, hears a Ticket's end and stops on shutdown. */
export interface CacheKeeper {
  /** The Models the core hands the Harness: real requests go through the gate the keeper was built around. */
  wrap(models: Models): Models;
  /** A Ticket's period ended: its conversations are idle, so nothing warms them any more. */
  ticketEnded(ticketId: string): void;
  /** Shutdown: every timer dropped, nothing new warmed. A warm in flight is aborted. */
  close(): void;
}

function defaultTimer(callback: () => void, ms: number): CacheTimer {
  const timer = setTimeout(callback, ms);
  timer.unref?.();
  return {
    cancel() {
      clearTimeout(timer);
    },
  };
}

/** Build one keeper around `gate` and the models below it; `wrap` installs it outside the gate. */
export function createCacheKeeper(input: CacheKeeperInput): CacheKeeper {
  const now = input.now ?? Date.now;
  const setTimer = input.setTimer ?? defaultTimer;
  const maxAgeMs = input.timings?.maxAgeMs ?? CACHE_KEEPER_MAX_AGE_MS;
  const runs = new Map<string, WarmRun>();
  const innerOf = (): Models => (typeof input.inner === "function" ? input.inner() : input.inner);
  const wrapped = new WeakMap<Models, Models>();

  const stop = (run: WarmRun): void => {
    if (runs.get(run.key) === run) runs.delete(run.key);
    run.timer?.cancel();
    run.timer = undefined;
    run.controller.abort();
  };
  const stopKey = (key: string): void => {
    const run = runs.get(key);
    if (run !== undefined) stop(run);
  };

  const schedule = (run: WarmRun): void => {
    const at = now();
    if (at >= run.startedAt + maxAgeMs) return stop(run);
    run.nextWarmAt = at + run.delayMs;
    // A timer can run late after a sleep or a blocked loop. Past half of the planned margin the replay is as likely to
    // be a full-price cache write as a read, so warming stops instead (pi's own rule, cache-warmer.js).
    run.refreshDeadlineAt = run.nextWarmAt + Math.floor(Math.max(0, run.ttlMs - run.delayMs) / 2);
    run.timer = setTimer(
      () => {
        void refresh(run).catch(() => stop(run));
      },
      Math.max(0, run.nextWarmAt - at),
    );
  };

  const refresh = async (run: WarmRun): Promise<void> => {
    run.timer = undefined;
    if (runs.get(run.key) !== run) return;
    const at = now();
    if (at > run.refreshDeadlineAt || at >= run.startedAt + maxAgeMs) return stop(run);
    const decision = evaluateCacheWarming(run.model, run.promptTokens, "streaming");
    if (decision.action !== "warm") return stop(run);
    // Never ping a provider whose gate is closed, and never wait for one: a warm that cannot go now does not go.
    const admission = input.gate.tryBegin(run.model.provider, { labels: run.labels });
    if (admission.kind !== "send") return stop(run);
    let headers: Readonly<Record<string, string>> = {};
    let changed = false;
    const options: WarmOptions = {
      ...getCacheWarmingRequestOptions(run.options, run.controller.signal),
      [CACHE_WARM_FLAG]: true,
      onResponse: async (response: ProviderResponse): Promise<void> => {
        headers = response.headers;
      },
      onPayload: async (payload: unknown): Promise<undefined> => {
        if (payloadIdentityOf(payload) !== run.identity) {
          changed = true;
          // Throwing here fails the request before the provider is called: a changed prefix sends nothing, spends nothing.
          throw new Error("cache keeper: the warm payload does not repeat the request");
        }
        return undefined;
      },
    };
    let message: AssistantMessage;
    try {
      message = await innerOf().streamSimple(run.model, run.context, options).result();
    } catch {
      admission.lease.aborted();
      return stop(run);
    }
    if (changed || message.stopReason === "aborted") {
      admission.lease.aborted();
      return stop(run);
    }
    if (message.stopReason === "error") {
      const kind = limitKindOf(message.errorMessage);
      if (kind !== undefined) admission.lease.limited(kind, retryAfterOf(headers, message.errorMessage, input.gate.now()));
      else {
        const failure = failureKindOf(message.errorMessage);
        if (failure !== undefined) admission.lease.failed(failure);
        else admission.lease.answered();
      }
      return stop(run);
    }
    admission.lease.answered();
    if (runs.get(run.key) === run) schedule(run);
  };

  // The warm options as the real request last saw them: one-token replay of the same context, with the payload guard.
  const afterResponse = (labels: RequestLabels, key: string, model: Model<Api>, context: Context, options: SimpleStreamOptions | undefined, seen: { identity?: string; longCache: boolean }, message: AssistantMessage): void => {
    // A warm scheduled before this response is stale the moment the response arrives.
    stopKey(key);
    // Only a response that ended in tool calls is followed by another request of the same run: that is the signal that
    // the cache entry is worth keeping. A final answer or an error ends the run, and nothing is warmed for it.
    if (message.stopReason !== "toolUse" || seen.identity === undefined || seen.longCache || options === undefined) return;
    const ttlMs = getPromptCacheTtlMs(model, options);
    if (ttlMs === undefined || !isCacheWarmingReplayable(model, options)) return;
    const delayMs = input.timings?.warmDelayMs ?? getCacheWarmingDelayMs(ttlMs);
    if (delayMs === undefined) return;
    const promptTokens = message.usage.input + message.usage.cacheRead + message.usage.cacheWrite;
    if (!(promptTokens > 0)) return;
    const startedAt = now();
    const run: WarmRun = {
      key,
      labels,
      model,
      context,
      options,
      identity: seen.identity,
      promptTokens,
      ttlMs,
      delayMs,
      startedAt,
      nextWarmAt: startedAt + delayMs,
      refreshDeadlineAt: startedAt + delayMs,
      timer: undefined,
      controller: new AbortController(),
    };
    runs.set(key, run);
    schedule(run);
  };

  const streamOf = (model: Model<Api>, context: Context, options: SimpleStreamOptions | undefined, target: Models) => {
    const labels = requestLabelsOf(options?.telemetry);
    const key = labels === undefined ? undefined : `${labels["pivot.role"]}:${labels["pivot.conversation"]}`;
    if (labels === undefined || key === undefined) {
      // A request no core bundle labeled (a test, an evaluation): it is never warmed and changes nothing.
      return (target.streamSimple as (m: Model<Api>, c: Context, o?: SimpleStreamOptions) => ReturnType<Models["streamSimple"]>)(model, context, options);
    }
    // A new real request is the warm's deadline: whatever was planned or in flight for this conversation ends here and
    // the next warm is decided by this response.
    stopKey(key);
    const seen: { identity?: string; longCache: boolean } = { longCache: false };
    const previous = options?.onPayload;
    const observed: SimpleStreamOptions = {
      ...options,
      onPayload: async (payload: unknown, payloadModel: Model<Api>) => {
        const next = await previous?.(payload, payloadModel);
        const final = next ?? payload;
        seen.identity = payloadIdentityOf(final);
        seen.longCache = asksForLongCache(final, options);
        return next;
      },
    };
    const stream = (target.streamSimple as (m: Model<Api>, c: Context, o?: SimpleStreamOptions) => ReturnType<Models["streamSimple"]>)(model, context, observed);
    void stream
      .result()
      .then(
        (message) => afterResponse(labels, key, model, context, options, seen, message),
        () => undefined,
      )
      .catch(() => undefined);
    return stream;
  };

  const wrap = (models: Models): Models => {
    const known = wrapped.get(models);
    if (known !== undefined) return known;
    const proxy = new Proxy(models, {
      get(target, property) {
        switch (property) {
          case "streamSimple":
            return (model: Model<Api>, context: Context, options?: SimpleStreamOptions) => streamOf(model, context, options, target);
          case "completeSimple": {
            // A compaction summary or another one-shot request changes the conversation's prefix: the planned warm for
            // it is dropped, and a one-shot request is never warmed itself.
            return (model: Model<Api>, context: Context, options?: SimpleStreamOptions) => {
              const labels = requestLabelsOf(options?.telemetry);
              if (labels !== undefined) stopKey(`${labels["pivot.role"]}:${labels["pivot.conversation"]}`);
              return (target.completeSimple as (m: Model<Api>, c: Context, o?: SimpleStreamOptions) => Promise<AssistantMessage>)(model, context, options);
            };
          }
          default: {
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          }
        }
      },
    });
    wrapped.set(models, proxy);
    return proxy;
  };

  return {
    wrap,
    ticketEnded(ticketId) {
      for (const run of [...runs.values()]) if (run.labels["pivot.ticket"] === ticketId) stop(run);
    },
    close() {
      for (const run of [...runs.values()]) stop(run);
    },
  };
}

/**
 * The host's models with the prompt cache keeper installed: the gate around them, the keeper around the gate. Absent a
 * keeper (the setting off, the default) this returns the models untouched, so the model path is the one it was.
 */
export function keptModels(models: Models | (() => Models), keeper: CacheKeeper, gate: ProviderGate): Models | (() => Models) {
  const install = (raw: Models): Models => keeper.wrap(withProviderGate(raw, gate));
  return typeof models === "function" ? () => install(models()) : install(models);
}

/** What the host hands the core for one open: the models, and — with the keeper on — the gate it wraps them with. */
export interface Arming {
  readonly models: Models | (() => Models);
  /** The gate the host built and wrapped the models with (the core keeps it: `providerGateInstance`); absent when off. */
  readonly gate: ProviderGate | undefined;
  readonly keeper: CacheKeeper | undefined;
}

/**
 * `models.cacheKeeper` (#545) at the host boundary. Off (the default, or unset): the models are the ones the host was
 * given, unchanged — the core builds the provider limit gate and wraps the models exactly as it did before, so the
 * payloads, the cost and the behaviour are the ones they were. On: the host builds the gate itself, because the keeper
 * asks it without waiting (`tryBegin`), wraps the models with it and wraps that with the keeper.
 */
export function armCacheKeeper(input: {
  readonly models: Models | (() => Models);
  readonly cacheKeeper?: boolean;
  readonly providerGate?: ProviderGateTimings;
  readonly timings?: CacheKeeperTimings;
}): Arming {
  if (input.cacheKeeper !== true) return { models: input.models, gate: undefined, keeper: undefined };
  const gate = createProviderGate({ ...(input.providerGate === undefined ? {} : { timings: input.providerGate }) });
  const keeper = createCacheKeeper({ gate, inner: input.models, ...(input.timings === undefined ? {} : { timings: input.timings }) });
  return { models: keptModels(input.models, keeper, gate), gate, keeper };
}
