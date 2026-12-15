// The provider limit gate (#543): one shared backoff per provider for rate-limit and overload failures.
//
// Before this module, a provider refusal reached Durable's own retry policy (three retries 2s, 4s, 8s apart, then
// `model_error`) and the Executor self-check resumed the same conversation after 1, 5, 15 and 30 minutes; every
// conversation kept its own clock, so Main and parallel Tickets each sent their own requests into the closed window
// (measured 2026-12-08/09: 36 Main 429s over 13.3 hours, then a failed Report). The gate sits on the `Models` object
// Durable calls for every conversation, so Main and all Tickets share one state per provider: a request that is
// refused waits inside its own call until the window opens, one request probes first, and the others follow when the
// provider answers again. A retry-after hint (headers or error text) sets the wait when the provider gives one;
// otherwise the wait doubles from the base delay up to the cap. The gate never resends a request that already
// produced content, and a request whose wait budget runs out fails at once with the time of the next allowed try
// instead of queueing behind the same limit twice.
import { createAssistantMessageEventStream, isRetryableAssistantError, type Api, type AssistantMessage, type AssistantMessageEventStream, type Context, type Model, type Models, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ProviderGateTimings } from "./options.ts";
import { requestLabelsOf, type RequestLabels } from "./request-labels.ts";
/** What a provider limit failure is: a rate limit (429 and its wording) or an overload (529/503 and its wording). */
export type ProviderLimitKind = "rate-limited" | "overloaded";

/** What a non-retried provider refusal is: a credential or account permission the person must fix. */
export type ProviderFailureKind = "organization" | "authentication" | "permission";

/** How long one backoff step may be, when the provider names no time. */
export const DEFAULT_PROVIDER_GATE_TIMINGS = {
  // The first wait after a limit failure, doubling each further failure of the same episode.
  baseDelayMs: 15_000,
  // The cap of one exponential wait (the issue's 15s, 30s, 1, 2, 5, 10 minutes).
  maxDelayMs: 600_000,
  // A provider-named wait (retry-after) longer than this is not waited out: the request fails at once with that time.
  maxHintWaitMs: 2 * 60 * 60_000,
  // How many gate waits one request may sit through before it is refused.
  maxWaits: 40,
  // How long, after a refusal, requests for that provider fail at once.
  refuseForMs: 300_000,
  // Spacing between waiting requests as they flow again after a probe succeeds (the issue's 1-5 seconds).
  releaseSpacingMs: 2_000,
} as const;

/**
 * What a person is told: once when a provider starts failing with a limit or a refusable permission error, once more
 * when it answers again. The wording is fixed by provider-notice.ts, never the provider's own error text.
 */
export type ProviderLimitNotice =
  | {
      readonly kind: "limited";
      readonly provider: string;
      readonly reason: ProviderLimitKind;
      /** The request that hit the limit and the roles it belonged to, as the labels the core put on it say. */
      readonly affected: "main" | "ticket" | "all";
      /** When the gate will next send a request for this provider. */
      readonly nextTryAt: number;
      /** The start of this episode: the same value identifies its two notices. */
      readonly since: number;
    }
  | {
      readonly kind: "failed";
      readonly provider: string;
      readonly reason: ProviderFailureKind;
      readonly affected: "main" | "ticket" | "all";
      /** The start of this refusal episode: the same value identifies its notice and its recovery. */
      readonly since: number;
    }
  | { readonly kind: "recovered"; readonly provider: string; readonly since: number };

/** The outcome of asking the gate whether a request may start: send it (with its lease), refuse it, or aborted. */
export type GateAdmission =
  | { readonly kind: "send"; readonly lease: ProviderLease }
  | { readonly kind: "refuse"; readonly nextTryAt: number }
  | { readonly kind: "aborted" };

/** One request's claim on the provider: it reports how the attempt ended. */
export interface ProviderLease {
  /** Whether this attempt is the single probe that checks a closed window. */
  readonly probe: boolean;
  /** The attempt ended without a limit failure: the provider answered, or failed for another reason. */
  answered(): void;
  /**
   * The attempt failed with a rate limit or overload. `retryAfterMs` is the wait the provider named, if any. Returns
   * whether the request should try again through the gate, and the time of the next allowed try either way.
   */
  limited(reason: ProviderLimitKind, retryAfterMs: number | undefined): { readonly retry: boolean; readonly nextTryAt: number };
  /**
   * The attempt was refused for authentication or permission. The gate never retries it or waits on it; the person is
   * told once per episode and once more when the provider answers again.
   */
  failed(reason: ProviderFailureKind): void;
  /** The attempt was aborted before it ended; a probe lets the next waiter take over. */
  aborted(): void;
}

/** The shared per-provider gate every model request of one open goes through. */
export interface ProviderGate {
  /** Waits until a request for `provider` may be sent. `signal` ends the wait as aborted. */
  begin(provider: string, input?: { readonly signal?: AbortSignal; readonly labels?: RequestLabels }): Promise<GateAdmission>;
  /**
   * The same admission, without ever waiting: a provider that is limited, refusing, probing or spaced returns `refuse`
   * at once with the time of the next allowed try. A cache warm (#545) sends only when the window is open right now.
   */
  tryBegin(provider: string, input?: { readonly signal?: AbortSignal; readonly labels?: RequestLabels }): GateAdmission;
  /** Refuses requests for `provider` for `refuseForMs`, at once, until `nextTryAt` at the earliest. Returns that time. */
  refuse(provider: string, nextTryAt: number): number;
  /** The clock the gate reads, for callers building a refusal time. */
  now(): number;
  /** How many gate waits one request may sit through (`maxWaits`). */
  readonly maxWaits: number;
  /** Who receives the episode's notices. A host that creates the gate hands it to the core, which sets this last. */
  setNotice(listener: (notice: ProviderLimitNotice) => void): void;
}

/** Whether a value is a gate, as `options.providerGate` carries one from a host that created it (#545). */
export function isProviderGate(value: unknown): value is ProviderGate {
  return typeof value === "object" && value !== null && typeof (value as ProviderGate).begin === "function" && typeof (value as ProviderGate).tryBegin === "function";
}

/** What one gate reads: its timings, its notice listener, and the clock and sleep it waits with. */
export interface ProviderGateInput {
  readonly timings?: ProviderGateTimings;
  /** Receives the episode's notices; never awaited, so a slow messenger cannot delay a model call. */
  readonly notice?: (notice: ProviderLimitNotice) => void;
  readonly now?: () => number;
  // Resolves true when `ms` passed, false when `signal` aborted first. Tests inject one that advances their clock.
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<boolean>;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const done = (): void => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    };
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// Rate-limit wording, in the order the providers send it: a 429 status, the Anthropic/OpenAI/Bedrock texts, and the
// throttling codes. The lookarounds keep a request id or a byte count from reading as a status.
const RATE_LIMIT = /(?<![a-z0-9])429(?![a-z0-9])|rate[ _-]?limit|too many requests|throttl|slow_down|rate increased too quickly|ResourceExhausted/i;
// Overload wording: Anthropic's 529 overloaded_error, the "busy"/"capacity"/"high demand" gateway texts, and 503/529.
const OVERLOADED = /overload|server_busy|servers are currently busy|currently experiencing high demand|model is at capacity|admission ceiling|(?<![a-z0-9])(?:503|529)(?![a-z0-9])|service.?(?:is.?)?(?:temporarily.?)?unavailable/i;

/**
 * Whether a failed provider message is a rate limit or an overload the gate should wait out; undefined for a size
 * refusal, an auth error, an account quota/billing exhaustion (which pi-ai refuses to retry) or any other text.
 */
export function limitKindOf(errorMessage: string | undefined): ProviderLimitKind | undefined {
  if (!errorMessage) return undefined;
  const message = { stopReason: "error", errorMessage } as AssistantMessage;
  // pi-ai's own answer (utils/retry.js): quota and billing failures are not a throttle, whatever status carried them.
  if (!isRetryableAssistantError(message)) return undefined;
  if (RATE_LIMIT.test(errorMessage)) return "rate-limited";
  if (OVERLOADED.test(errorMessage)) return "overloaded";
  return undefined;
}

// An organization refusing the current sign-in (Anthropic's 403 permission_error oauth_not_allowed_for_organization):
// fixed wording in the notice names only the provider, never an organization id or the provider's sentence.
const ORGANIZATION_REFUSAL = /oauth_not_allowed_for_organization|not (?:allowed|permitted) for (?:this|your) organization|organization[^\n]{0,60}(?:does not allow|not allowed|disabled)/i;
const AUTHENTICATION_REFUSAL = /(?<![a-z0-9])401(?![a-z0-9])|authentication[ _-]?error|invalid[ _-]?api[ _-]?key|unauthori[sz]ed|invalid x-api-key|credential/i;
const PERMISSION_REFUSAL = /(?<![a-z0-9])403(?![a-z0-9])|permission[ _-]?error|forbidden|access denied|does not have access/i;

/**
 * Whether a failed provider message is an authentication or permission refusal the gate must not retry like a limit:
 * a wrong or disallowed credential, or an account/org refused access. Undefined for a transient or throttling failure
 * (pi-ai retries those), a quota/billing exhaustion and any other text.
 */
export function failureKindOf(errorMessage: string | undefined): ProviderFailureKind | undefined {
  if (!errorMessage) return undefined;
  // Explicit refusals win over pi-ai's retryable wording: an HTTP 403 permission error is never retried like a 429.
  if (ORGANIZATION_REFUSAL.test(errorMessage)) return "organization";
  if (AUTHENTICATION_REFUSAL.test(errorMessage)) return "authentication";
  if (PERMISSION_REFUSAL.test(errorMessage)) return "permission";
  return undefined;
}

const UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1, msec: 1, msecs: 1, millisecond: 1, milliseconds: 1,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
};

function amountMs(value: string, unit: string): number | undefined {
  const factor = UNIT_MS[unit.toLowerCase()];
  const number = Number.parseFloat(value);
  if (factor === undefined || !Number.isFinite(number) || number < 0) return undefined;
  return number * factor;
}

// `retry-after: 30`, `retry after 1500ms`, `try again in 20 seconds`, and the message form providers send with no
// header. Only plain words and amounts, never a provider's own sentence.
const RETRY_AFTER_TEXT = /retry[- ]?after[:= ]+(\d+(?:\.\d+)?)\s*(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m)\b/i;
const TRY_AGAIN_TEXT = /try again (?:in|after) (\d+(?:\.\d+)?)\s*(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m)\b/i;

/**
 * The wait a provider named for this failure, in milliseconds: the standard `retry-after-ms` and `retry-after` HTTP
 * headers when the response reported them (a number of seconds or an HTTP date), else a delay the error text names.
 * Undefined when nothing named one, which leaves the gate's exponential delay in charge.
 */
export function retryAfterOf(headers: Readonly<Record<string, string>> | undefined, errorMessage: string | undefined, now: number): number | undefined {
  const found: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) found[key.toLowerCase()] = value;
  const afterMs = found["retry-after-ms"];
  if (afterMs !== undefined) {
    const value = Number.parseFloat(afterMs);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  const after = found["retry-after"];
  if (after !== undefined) {
    const seconds = Number.parseFloat(after);
    if (Number.isFinite(seconds) && seconds >= 0 && /^\s*\d+(?:\.\d+)?\s*$/.test(after)) return seconds * 1000;
    const at = Date.parse(after);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  for (const pattern of [RETRY_AFTER_TEXT, TRY_AGAIN_TEXT]) {
    const match = pattern.exec(errorMessage ?? "");
    if (match !== null && match[1] !== undefined && match[2] !== undefined) {
      const value = amountMs(match[1], match[2]);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

type Affected = "main" | "ticket" | "all";

function affectedOf(labels: RequestLabels | undefined): Affected {
  if (labels === undefined) return "all";
  return labels["pivot.role"] === "main" ? "main" : "ticket";
}

interface Probe {
  readonly waiting: Promise<void>;
  readonly release: () => void;
}

interface Episode {
  readonly since: number;
  strike: number;
  until: number;
  announced: boolean;
  probe: Probe | undefined;
  // Requests waiting on this episode right now: they are the ones released spaced apart when it ends.
  waiters: number;
}

interface FailureEpisode {
  readonly since: number;
  readonly reason: ProviderFailureKind;
  announced: boolean;
}

interface ProviderState {
  episode: Episode | undefined;
  failure: FailureEpisode | undefined;
  refuseUntil: number;
  refuseNextAt: number | undefined;
  // The requests released by a recovery, let through one every `releaseSpacingMs`; absent when nobody waited.
  release: { remaining: number; next: number } | undefined;
}

/** The gate one open uses: one state per provider id, shared by Main and every Ticket. */
export function createProviderGate(input: ProviderGateInput = {}): ProviderGate {
  const timings = { ...DEFAULT_PROVIDER_GATE_TIMINGS, ...input.timings };
  const now = input.now ?? (() => Date.now());
  const sleep = input.sleep ?? abortableSleep;
  const states = new Map<string, ProviderState>();
  const stateOf = (provider: string): ProviderState => {
    let state = states.get(provider);
    if (state === undefined) {
      state = { episode: undefined, failure: undefined, refuseUntil: 0, refuseNextAt: undefined, release: undefined };
      states.set(provider, state);
    }
    return state;
  };
  let notice = input.notice;
  const announce = (event: ProviderLimitNotice): void => {
    try {
      notice?.(event);
    } catch {
      // A notice listener that throws must not change the request's outcome.
    }
  };
  const releaseProbe = (episode: Episode): void => {
    const probe = episode.probe;
    episode.probe = undefined;
    probe?.release();
  };
  // The episode is over: the provider answered again (or failed for a reason that is not the refusal). Waiting
  // requests flow, spaced by `releaseSpacingMs`; one announced episode gets one recovery notice.
  const recover = (provider: string, state: ProviderState): void => {
    const episode = state.episode;
    const failure = state.failure;
    state.episode = undefined;
    state.failure = undefined;
    state.refuseUntil = 0;
    state.refuseNextAt = undefined;
    if (episode !== undefined) {
      const waiting = episode.waiters;
      releaseProbe(episode);
      state.release = waiting > 0 ? { remaining: waiting, next: now() } : undefined;
    }
    const since = episode?.announced === true ? episode.since : failure?.announced === true ? failure.since : undefined;
    if (since !== undefined) announce({ kind: "recovered", provider, since });
  };

  const leaseOf = (provider: string, probe: boolean, labels: RequestLabels | undefined): ProviderLease => {
    let settled = false;
    return {
      probe,
      answered() {
        if (settled) return;
        settled = true;
        recover(provider, stateOf(provider));
      },
      limited(reason, retryAfterMs) {
        const at = now();
        if (settled) return { retry: false, nextTryAt: at };
        settled = true;
        const state = stateOf(provider);
        if (state.failure !== undefined) {
          const previous = state.failure;
          state.failure = undefined;
          if (previous.announced) announce({ kind: "recovered", provider, since: previous.since });
        }
        let episode = state.episode;
        if (episode === undefined) {
          episode = { since: at, strike: 0, until: at, announced: false, probe: undefined, waiters: 0 };
          state.episode = episode;
        }
        episode.strike += 1;
        const hint = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? retryAfterMs : undefined;
        const waitMs = hint ?? Math.min(timings.baseDelayMs * 2 ** (episode.strike - 1), timings.maxDelayMs);
        // Never shorten a window another request already set: the longest wait wins.
        episode.until = Math.max(episode.until, at + waitMs);
        releaseProbe(episode);
        state.refuseUntil = 0;
        state.refuseNextAt = undefined;
        if (!episode.announced) {
          episode.announced = true;
          announce({ kind: "limited", provider, reason, affected: affectedOf(labels), nextTryAt: episode.until, since: episode.since });
        }
        if (episode.until - at > timings.maxHintWaitMs) {
          // The provider named a window too far to wait out: fail at once with that time, for `refuseForMs`.
          state.refuseUntil = at + timings.refuseForMs;
          state.refuseNextAt = episode.until;
          return { retry: false, nextTryAt: episode.until };
        }
        return { retry: true, nextTryAt: episode.until };
      },
      failed(reason) {
        if (settled) return;
        settled = true;
        const at = now();
        const state = stateOf(provider);
        // A refusal after a limit episode means the provider answered again (with a refusal): end the limit episode and
        // release its waiters, then record the refusal without any retry or wait.
        if (state.episode !== undefined) recover(provider, state);
        if (state.failure === undefined || state.failure.reason !== reason) {
          state.failure = { since: at, reason, announced: false };
        }
        if (!state.failure.announced) {
          state.failure.announced = true;
          announce({ kind: "failed", provider, reason, affected: affectedOf(labels), since: state.failure.since });
        }
      },
      aborted() {
        if (settled) return;
        settled = true;
        if (!probe) return;
        const state = stateOf(provider);
        if (state.episode?.probe !== undefined) releaseProbe(state.episode);
      },
    };
  };

  const gate: ProviderGate = {
    maxWaits: timings.maxWaits,
    now,
    async begin(provider, admission = {}) {
      const { signal } = admission;
      for (;;) {
        if (signal?.aborted) return { kind: "aborted" };
        const at = now();
        const state = stateOf(provider);
        if (at < state.refuseUntil) return { kind: "refuse", nextTryAt: state.refuseNextAt ?? state.refuseUntil };
        const episode = state.episode;
        if (episode === undefined) {
          // Requests the recovery released go one at a time, `releaseSpacingMs` apart; ordinary traffic after the
          // released ones is not held back.
          const release = state.release;
          if (release !== undefined) {
            if (release.remaining <= 0) state.release = undefined;
            else {
              if (at < release.next) {
                if (!(await sleep(release.next - at, signal))) return { kind: "aborted" };
                continue;
              }
              release.next = at + timings.releaseSpacingMs;
              release.remaining -= 1;
              if (release.remaining <= 0) state.release = undefined;
            }
          }
          return { kind: "send", lease: leaseOf(provider, false, admission.labels) };
        }
        if (episode.probe !== undefined) {
          episode.waiters += 1;
          const ready = await waitFor(episode.probe.waiting, signal);
          episode.waiters -= 1;
          if (!ready) return { kind: "aborted" };
          continue;
        }
        if (at < episode.until) {
          if (episode.until - at > timings.maxHintWaitMs) {
            state.refuseUntil = at + timings.refuseForMs;
            state.refuseNextAt = episode.until;
            return { kind: "refuse", nextTryAt: episode.until };
          }
          episode.waiters += 1;
          const ready = await sleep(episode.until - at, signal);
          episode.waiters -= 1;
          if (!ready) return { kind: "aborted" };
          continue;
        }
        // The window is open: exactly one waiter probes, and the others wait for its answer.
        let release!: () => void;
        const waiting = new Promise<void>((resolve) => {
          release = resolve;
        });
        episode.probe = { waiting, release };
        return { kind: "send", lease: leaseOf(provider, true, admission.labels) };
      }
    },
    refuse(provider, nextTryAt) {
      const at = now();
      const state = stateOf(provider);
      state.refuseUntil = at + timings.refuseForMs;
      state.refuseNextAt = Math.max(nextTryAt, state.refuseUntil);
      state.release = undefined;
      return state.refuseNextAt;
    },
    // `begin` without its waits: every branch that would sleep or queue answers `refuse` with the time it would wait
    // for, so a caller that must not wait (a cache warm) only sends into an open window.
    tryBegin(provider, admission = {}) {
      if (admission.signal?.aborted) return { kind: "aborted" };
      const at = now();
      const state = stateOf(provider);
      if (at < state.refuseUntil) return { kind: "refuse", nextTryAt: state.refuseNextAt ?? state.refuseUntil };
      const episode = state.episode;
      if (episode === undefined) {
        const release = state.release;
        if (release !== undefined) {
          if (release.remaining <= 0) state.release = undefined;
          else if (at < release.next) return { kind: "refuse", nextTryAt: release.next };
          else {
            release.next = at + timings.releaseSpacingMs;
            release.remaining -= 1;
            if (release.remaining <= 0) state.release = undefined;
          }
        }
        return { kind: "send", lease: leaseOf(provider, false, admission.labels) };
      }
      if (episode.probe !== undefined) return { kind: "refuse", nextTryAt: episode.until };
      if (at < episode.until) {
        // The same refusal `begin` gives a wait too long to sit out: no one waits it, the provider is closed.
        if (episode.until - at > timings.maxHintWaitMs) {
          state.refuseUntil = at + timings.refuseForMs;
          state.refuseNextAt = episode.until;
        }
        return { kind: "refuse", nextTryAt: episode.until };
      }
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      episode.probe = { waiting, release };
      return { kind: "send", lease: leaseOf(provider, true, admission.labels) };
    },
    setNotice(listener) {
      notice = listener;
    },
  };
  return gate;
}

function waitFor(promise: Promise<void>, signal?: AbortSignal): Promise<boolean> {
  if (signal === undefined) return promise.then(() => true);
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = (): void => resolve(false);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(!signal.aborted);
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// The Models wrapper: Durable calls `streamSimple` for a generation and `completeSimple` for a compaction summary,
// and both go through the gate here.
// ---------------------------------------------------------------------------------------------------------------

function noUsage() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

function synthetic(model: Model<Api>, stopReason: "error" | "aborted", errorMessage?: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: noUsage(),
    stopReason,
    ...(errorMessage === undefined ? {} : { errorMessage }),
    timestamp: Date.now(),
    durationMs: 0,
  };
}

// The fixed sentence a refused request fails with: the next time a request for this provider may start, in UTC, and
// never the provider's own words.
function refusalMessage(model: Model<Api>, nextTryAt: number): AssistantMessage {
  return synthetic(model, "error", `The model provider "${model.provider}" is rate-limited; the next attempt may start at ${new Date(nextTryAt).toISOString()}.`);
}

type Headers = Readonly<Record<string, string>>;

function captureResponse(options: SimpleStreamOptions | undefined, saw: (headers: Headers) => void): SimpleStreamOptions {
  const previous = options?.onResponse;
  return {
    ...options,
    onResponse: async (response, model) => {
      saw(response.headers);
      await previous?.(response, model);
    },
  };
}

function endWith(stream: AssistantMessageEventStream, message: AssistantMessage, reason: "error" | "aborted"): void {
  stream.push({ type: "error", reason, error: message });
  stream.end(message);
}

function gatedStream(provider: string, model: Model<Api>, options: SimpleStreamOptions | undefined, run: (options: SimpleStreamOptions) => AssistantMessageEventStream, gate: ProviderGate): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  const labels = requestLabelsOf(options?.telemetry);
  void (async () => {
    let waits = 0;
    for (;;) {
      const admission = await gate.begin(provider, { ...(options?.signal === undefined ? {} : { signal: options.signal }), ...(labels === undefined ? {} : { labels }) });
      if (admission.kind === "aborted") {
        endWith(out, synthetic(model, "aborted"), "aborted");
        return;
      }
      if (admission.kind === "refuse") {
        endWith(out, refusalMessage(model, admission.nextTryAt), "error");
        return;
      }
      let headers: Headers = {};
      const inner = run(captureResponse(options, (seen) => {
        headers = seen;
      }));
      let produced = false;
      let terminal: AssistantMessage | undefined;
      try {
        for await (const event of inner) {
          if (event.type === "done") {
            terminal = event.message;
            out.push(event);
          } else if (event.type === "error") {
            terminal = event.error;
          } else {
            // Anything past `start` means the provider began an answer: its failure is never sent again.
            if (event.type !== "start") produced = true;
            out.push(event);
          }
        }
        terminal ??= await inner.result();
      } catch (error) {
        terminal = synthetic(model, options?.signal?.aborted === true ? "aborted" : "error", error instanceof Error ? error.message : String(error));
      }
      if (terminal.stopReason === "aborted") {
        admission.lease.aborted();
        endWith(out, terminal, "aborted");
        return;
      }
      if (terminal.stopReason === "error") {
        const kind = limitKindOf(terminal.errorMessage);
        if (kind !== undefined) {
          const outcome = admission.lease.limited(kind, retryAfterOf(headers, terminal.errorMessage, gate.now()));
          // A request that already streamed content is never sent again: its failure goes through unchanged, while
          // the episode it opened still holds future requests back.
          if (produced) {
            endWith(out, terminal, "error");
            return;
          }
          waits += 1;
          if (outcome.retry && waits <= gate.maxWaits) continue;
          const at = outcome.retry ? gate.refuse(provider, outcome.nextTryAt) : outcome.nextTryAt;
          endWith(out, refusalMessage(model, at), "error");
          return;
        }
        // A credential or account permission refusal is never retried like a limit: one sanitized notice tells the
        // person what to fix, and the provider's error passes on for diagnostics as before.
        const failure = failureKindOf(terminal.errorMessage);
        if (failure !== undefined) {
          admission.lease.failed(failure);
          endWith(out, terminal, "error");
          return;
        }
        admission.lease.answered();
        endWith(out, terminal, "error");
        return;
      }
      admission.lease.answered();
      out.end(terminal);
      return;
    }
  })();
  return out;
}

async function gatedComplete(provider: string, model: Model<Api>, options: SimpleStreamOptions | undefined, run: (options: SimpleStreamOptions) => Promise<AssistantMessage>, gate: ProviderGate): Promise<AssistantMessage> {
  const labels = requestLabelsOf(options?.telemetry);
  let waits = 0;
  for (;;) {
    const admission = await gate.begin(provider, { ...(options?.signal === undefined ? {} : { signal: options.signal }), ...(labels === undefined ? {} : { labels }) });
    if (admission.kind === "aborted") return synthetic(model, "aborted");
    if (admission.kind === "refuse") return refusalMessage(model, admission.nextTryAt);
    let headers: Headers = {};
    let message: AssistantMessage;
    try {
      message = await run(captureResponse(options, (seen) => {
        headers = seen;
      }));
    } catch (error) {
      admission.lease.aborted();
      throw error;
    }
    if (message.stopReason === "error") {
      const kind = limitKindOf(message.errorMessage);
      if (kind !== undefined) {
        const outcome = admission.lease.limited(kind, retryAfterOf(headers, message.errorMessage, gate.now()));
        waits += 1;
        if (outcome.retry && waits <= gate.maxWaits) continue;
        const at = outcome.retry ? gate.refuse(provider, outcome.nextTryAt) : outcome.nextTryAt;
        return refusalMessage(model, at);
      }
      const failure = failureKindOf(message.errorMessage);
      if (failure !== undefined) {
        admission.lease.failed(failure);
        return message;
      }
    }
    admission.lease.answered();
    return message;
  }
}

const gated = new WeakMap<Models, WeakMap<ProviderGate, Models>>();

/**
 * The same `Models`, with `streamSimple` and `completeSimple` sending through `gate`: a rate-limit or overload failure
 * waits on the shared per-provider window and is tried again, while every other method stays the target's own.
 */
export function withProviderGate(models: Models, gate: ProviderGate): Models {
  const known = gated.get(models)?.get(gate);
  if (known !== undefined) return known;
  const wrapped = new Proxy(models, {
    get(target, property) {
      switch (property) {
        case "streamSimple":
          return (model: Model<Api>, context: Context, options?: SimpleStreamOptions) =>
            gatedStream(model.provider, model, options, (next) => (target.streamSimple as (m: Model<Api>, c: Context, o?: SimpleStreamOptions) => AssistantMessageEventStream)(model, context, next), gate);
        case "completeSimple":
          return (model: Model<Api>, context: Context, options?: SimpleStreamOptions) =>
            gatedComplete(model.provider, model, options, (next) => (target.completeSimple as (m: Model<Api>, c: Context, o?: SimpleStreamOptions) => Promise<AssistantMessage>)(model, context, next), gate);
        default: {
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
      }
    },
  });
  let byGate = gated.get(models);
  if (byGate === undefined) {
    byGate = new WeakMap<ProviderGate, Models>();
    gated.set(models, byGate);
  }
  byGate.set(gate, wrapped);
  return wrapped;
}

/**
 * `models` with the gate installed, keeping a thunk a thunk: the Harness reads the registry at each access, and the
 * same raw registry always gets the same wrapped object.
 */
export function gatedModels(models: Models | (() => Models), gate: ProviderGate): Models | (() => Models) {
  const wrap = (raw: Models): Models => withProviderGate(raw, gate);
  return typeof models === "function" ? () => wrap(models()) : wrap(models);
}
