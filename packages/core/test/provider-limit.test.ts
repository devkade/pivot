// #543: the provider limit gate. One shared backoff per provider for rate-limit and overload failures, retry-after
// and exponential waits, one notice when the provider stops and one when it answers again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEventStream, type Context, type Model, type Models, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ProviderGateTimings } from "../src/options.ts";
import { createProviderGate, failureKindOf, limitKindOf, retryAfterOf, withProviderGate, type ProviderLimitNotice } from "../src/provider-limit.ts";
import { labelRequest } from "../src/request-labels.ts";

const MODEL: Model<Api> = {
  id: "main-1",
  name: "main-1",
  api: "faux" as Api,
  provider: "mock-provider",
  baseUrl: "http://localhost",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
};

function message(stopReason: AssistantMessage["stopReason"], errorMessage?: string): AssistantMessage {
  return {
    role: "assistant",
    content: stopReason === "stop" ? [{ type: "text", text: "done" }] : [],
    api: MODEL.api,
    provider: MODEL.provider,
    model: MODEL.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason,
    ...(errorMessage === undefined ? {} : { errorMessage }),
    timestamp: 0,
  };
}

function streamOf(result: AssistantMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    if (result.stopReason === "error" || result.stopReason === "aborted") stream.push({ type: "error", reason: result.stopReason === "aborted" ? "aborted" : "error", error: result });
    else stream.push({ type: "done", reason: "stop", message: result });
    stream.end(result);
  });
  return stream;
}

type Script = (model: Model<Api>, options: SimpleStreamOptions | undefined, attempt: number) => AssistantMessage;

function scriptedModels(now: () => number, script: Script) {
  const attempts: { at: number; options: SimpleStreamOptions | undefined }[] = [];
  const models = {
    streamSimple(model: Model<Api>, _context: Context, options?: SimpleStreamOptions): AssistantMessageEventStream {
      attempts.push({ at: now(), options });
      return streamOf(script(model, options, attempts.length));
    },
    async completeSimple(model: Model<Api>, _context: Context, options?: SimpleStreamOptions): Promise<AssistantMessage> {
      attempts.push({ at: now(), options });
      return script(model, options, attempts.length);
    },
  } as unknown as Models;
  return { models, attempts };
}

interface TestClock {
  readonly now: () => number;
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<boolean>;
  readonly advance: (to: number) => Promise<void>;
}

// A fake wall clock: a sleep wakes only when the test advances time past it.
function testClock(start = 1_000_000): TestClock {
  let time = start;
  const timers: { readonly at: number; readonly wake: () => void }[] = [];
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  return {
    now: () => time,
    sleep(ms, signal) {
      return new Promise((resolve) => {
        if (signal?.aborted) {
          resolve(false);
          return;
        }
        const timer = { at: time + ms, wake: () => resolve(true) };
        timers.push(timer);
        signal?.addEventListener("abort", () => resolve(false), { once: true });
      });
    },
    async advance(to) {
      for (;;) {
        await flush();
        const next = timers.filter((timer) => timer.at <= to).sort((a, b) => a.at - b.at)[0];
        if (next === undefined) break;
        timers.splice(timers.indexOf(next), 1);
        time = Math.max(time, next.at);
        next.wake();
      }
      time = Math.max(time, to);
      await flush();
    },
  };
}

const timings = (overrides: Partial<ProviderGateTimings> = {}): ProviderGateTimings => ({
  baseDelayMs: 1_000,
  maxDelayMs: 8_000,
  maxHintWaitMs: 60_000,
  maxWaits: 3,
  refuseForMs: 5_000,
  releaseSpacingMs: 500,
  ...overrides,
});

test("limitKindOf names rate limits and overloads and leaves a size refusal or an account quota alone", () => {
  assert.equal(limitKindOf('429 {"type":"error","error":{"type":"rate_limit_error","message":"Too many requests"}}'), "rate-limited");
  assert.equal(limitKindOf("Provider returned 429 rate_limit_error"), "rate-limited");
  assert.equal(limitKindOf('529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'), "overloaded");
  assert.equal(limitKindOf("503 Service Unavailable"), "overloaded");
  assert.equal(limitKindOf("The request exceeds the model's context window."), undefined);
  assert.equal(limitKindOf("insufficient_quota: you exceeded your current quota"), undefined);
  assert.equal(limitKindOf("401 authentication_error: invalid api key"), undefined);
  assert.equal(limitKindOf(undefined), undefined);
});

test("failureKindOf names authentication and permission refusals and leaves limits, quota and overflow alone", () => {
  assert.equal(failureKindOf('403 {"type":"error","error":{"type":"permission_error","message":"OAuth authentication is currently not allowed for this organization (oauth_not_allowed_for_organization)"}}'), "organization");
  assert.equal(failureKindOf("403 Forbidden"), "permission");
  assert.equal(failureKindOf("401 authentication_error: invalid api key"), "authentication");
  assert.equal(failureKindOf("429 rate_limit_error: Too many requests"), undefined);
  assert.equal(failureKindOf("529 overloaded_error: Overloaded"), undefined);
  assert.equal(failureKindOf("insufficient_quota: you exceeded your current quota"), undefined);
  assert.equal(failureKindOf("The request exceeds the model's context window."), undefined);
  assert.equal(failureKindOf(undefined), undefined);
});

test("retryAfterOf reads the standard headers first, then a delay the error text names", () => {
  assert.equal(retryAfterOf({ "Retry-After-Ms": "1500" }, undefined, 0), 1500);
  assert.equal(retryAfterOf({ "retry-after": "30" }, undefined, 0), 30_000);
  assert.equal(retryAfterOf({ "retry-after": new Date(10_000).toUTCString() }, undefined, 4_000), 6_000);
  assert.equal(retryAfterOf(undefined, "Rate limited; retry after 12 seconds.", 0), 12_000);
  assert.equal(retryAfterOf({}, "Overloaded; try again in 0.5s.", 0), 500);
  assert.equal(retryAfterOf({}, "Overloaded", 0), undefined);
});

test("one episode: notices once each way, exponential waits, recovery clears the episode", async () => {
  const clock = testClock();
  const notices: ProviderLimitNotice[] = [];
  const gate = createProviderGate({ timings: timings(), notice: (notice) => notices.push(notice), now: clock.now, sleep: clock.sleep });
  const first = await gate.begin("mock-provider", { labels: { "pivot.role": "main", "pivot.conversation": 1 } });
  assert.equal(first.kind, "send");
  if (first.kind !== "send") throw new Error("unreachable");
  assert.equal(first.lease.probe, false);
  const failed = first.lease.limited("rate-limited", undefined);
  assert.deepEqual(failed, { retry: true, nextTryAt: 1_001_000 });
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0], { kind: "limited", provider: "mock-provider", reason: "rate-limited", affected: "main", nextTryAt: 1_001_000, since: 1_000_000 });

  // The window is closed: a new request waits until it opens, then probes.
  const waiting = gate.begin("mock-provider");
  let settled = false;
  void waiting.then(() => {
    settled = true;
  });
  await clock.advance(1_000_500);
  assert.equal(settled, false, "no request starts before the window opens");
  await clock.advance(1_001_000);
  const probe = await waiting;
  assert.equal(probe.kind, "send");
  if (probe.kind !== "send") throw new Error("unreachable");
  assert.equal(probe.lease.probe, true);

  // The probe fails too: the wait doubles and still no second notice.
  const second = probe.lease.limited("rate-limited", undefined);
  assert.deepEqual(second, { retry: true, nextTryAt: 1_003_000 });
  assert.equal(notices.length, 1);

  // Another waiter waits on the probe's window, not on its own retry.
  const third = gate.begin("mock-provider");
  await clock.advance(1_002_500);
  await clock.advance(1_003_000);
  const recovered = await third;
  assert.equal(recovered.kind, "send");
  if (recovered.kind !== "send") throw new Error("unreachable");
  assert.equal(recovered.lease.probe, true);
  recovered.lease.answered();
  assert.equal(notices.length, 2);
  assert.deepEqual(notices[1], { kind: "recovered", provider: "mock-provider", since: 1_000_000 });
});

test("waiters share one probe: nobody else starts while it is out, and they flow again spaced apart", async () => {
  const clock = testClock();
  const gate = createProviderGate({ timings: timings(), now: clock.now, sleep: clock.sleep });
  const first = await gate.begin("mock-provider");
  if (first.kind !== "send") throw new Error("unreachable");
  first.lease.limited("overloaded", undefined);

  const one = gate.begin("mock-provider");
  const two = gate.begin("mock-provider");
  const three = gate.begin("mock-provider");
  await clock.advance(1_001_000);
  const probe = await one;
  assert.equal(probe.kind, "send");
  if (probe.kind !== "send") throw new Error("unreachable");
  assert.equal(probe.lease.probe, true);
  // The other two wait for the probe's answer; neither has a lease yet.
  const settled: string[] = [];
  void two.then((admission) => settled.push(admission.kind === "send" ? "two" : admission.kind));
  void three.then((admission) => settled.push(admission.kind === "send" ? "three" : admission.kind));
  await clock.advance(1_001_000);
  assert.deepEqual(settled, [], "no second request while the probe is out");

  probe.lease.answered();
  await clock.advance(1_001_000);
  assert.deepEqual(settled, ["two"], "the first waiter flows at once");
  await clock.advance(1_001_500);
  assert.deepEqual(settled, ["two", "three"], "the next waiter flows one spacing later");
  const [a, b] = await Promise.all([two, three]);
  assert.equal(a.kind, "send");
  assert.equal(b.kind, "send");
  if (a.kind === "send") a.lease.answered();
  if (b.kind === "send") b.lease.answered();
});

test("a retry-after hint sets the wait; one farther than the gate waits out is refused at once with that time", async () => {
  const clock = testClock();
  const notices: ProviderLimitNotice[] = [];
  const gate = createProviderGate({ timings: timings(), notice: (notice) => notices.push(notice), now: clock.now, sleep: clock.sleep });
  const first = await gate.begin("mock-provider");
  if (first.kind !== "send") throw new Error("unreachable");
  const outcome = first.lease.limited("rate-limited", 4_000);
  assert.deepEqual(outcome, { retry: true, nextTryAt: 1_004_000 });

  // The provider names six hours: not waited out. The request fails at once with that time, and requests refuse.
  await clock.advance(1_004_000);
  const second = await gate.begin("mock-provider");
  if (second.kind !== "send") throw new Error("unreachable");
  const far = second.lease.limited("rate-limited", 6 * 60 * 60_000);
  assert.equal(far.retry, false);
  assert.equal(far.nextTryAt, 1_004_000 + 6 * 60 * 60_000);
  const refused = await gate.begin("mock-provider");
  assert.deepEqual(refused, { kind: "refuse", nextTryAt: 1_004_000 + 6 * 60 * 60_000 });
  assert.equal(notices.length, 1, "the far reset still tells the person once");
});

test("a 403 permission refusal is announced once without waiting or retrying, then recovered when the provider answers", async () => {
  const clock = testClock();
  const notices: ProviderLimitNotice[] = [];
  const gate = createProviderGate({ timings: timings(), notice: (notice) => notices.push(notice), now: clock.now, sleep: clock.sleep });
  const { models, attempts } = scriptedModels(clock.now, (_model, _options, attempt) =>
    attempt <= 2 ? message("error", '403 {"type":"error","error":{"type":"permission_error","message":"OAuth authentication is currently not allowed for this organization (oauth_not_allowed_for_organization)"}}') : message("stop"));
  const wrapped = withProviderGate(models, gate);
  const span = {};
  labelRequest(span, { "pivot.role": "main", "pivot.conversation": 1 });
  const options = { telemetry: span } as unknown as SimpleStreamOptions;
  const context = { messages: [] } as unknown as Context;

  const first = await wrapped.streamSimple(MODEL, context, options).result();
  assert.equal(first.stopReason, "error");
  assert.equal(attempts.length, 1, "a 403 is not retried or waited out");
  assert.deepEqual(notices, [{ kind: "failed", provider: "mock-provider", reason: "organization", affected: "main", since: 1_000_000 }]);

  const second = await wrapped.streamSimple(MODEL, context, options).result();
  assert.equal(second.stopReason, "error");
  assert.equal(attempts.length, 2);
  assert.equal(notices.length, 1, "a repeated refusal in the same episode is not announced again");

  const third = await wrapped.streamSimple(MODEL, context, options).result();
  assert.equal(third.stopReason, "stop");
  assert.equal(attempts.length, 3);
  // The done event resolves the result before the gate's completion callback runs.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(notices[1], { kind: "recovered", provider: "mock-provider", since: 1_000_000 });

  await wrapped.streamSimple(MODEL, context, options).result();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notices.length, 2, "a later success announces no second recovery");
});

test("a server error after denied access does not announce recovery until a successful answer", async () => {
  const notices: ProviderLimitNotice[] = [];
  const gate = createProviderGate({ notice: (notice) => notices.push(notice) });
  const { models } = scriptedModels(Date.now, (_model, _options, attempt) =>
    attempt === 1 ? message("error", "403 permission_error") : attempt <= 3 ? message("error", "500 server error") : message("stop"));
  const wrapped = withProviderGate(models, gate);
  const context = { messages: [] } as unknown as Context;
  await wrapped.streamSimple(MODEL, context).result();
  await wrapped.streamSimple(MODEL, context).result();
  await wrapped.completeSimple(MODEL, context);
  assert.deepEqual(notices.map((notice) => notice.kind), ["failed"]);
  await wrapped.completeSimple(MODEL, context);
  assert.deepEqual(notices.map((notice) => notice.kind), ["failed", "recovered"]);
});

test("withProviderGate waits through a 429, retries once, and announces one episode then recovery", async () => {
  const clock = testClock();
  const notices: ProviderLimitNotice[] = [];
  const gate = createProviderGate({ timings: timings(), notice: (notice) => notices.push(notice), now: clock.now, sleep: clock.sleep });
  const { models, attempts } = scriptedModels(clock.now, (_model, options, attempt) => {
    if (attempt === 1) {
      void options?.onResponse?.({ status: 429, headers: { "retry-after": "2" } }, MODEL);
      return message("error", "429 rate_limit_error: Too many requests");
    }
    return message("stop");
  });
  const wrapped = withProviderGate(models, gate);
  const span = {};
  labelRequest(span, { "pivot.role": "main", "pivot.conversation": 1 });
  const result = wrapped.streamSimple(MODEL, { messages: [] } as unknown as Context, { telemetry: span } as unknown as SimpleStreamOptions).result();
  await clock.advance(1_001_999);
  assert.equal(attempts.length, 1, "the retry waits for the retry-after the provider named");
  await clock.advance(1_002_000);
  const final = await result;
  assert.equal(final.stopReason, "stop");
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1]!.at - attempts[0]!.at, 2_000, "the second attempt waited the retry-after");
  assert.deepEqual(notices.map((notice) => notice.kind), ["limited", "recovered"]);
  assert.equal(notices[0]!.kind === "limited" ? notices[0]!.affected : undefined, "main");
  if (notices[0]!.kind === "limited") assert.equal(notices[0]!.nextTryAt, 1_002_000);
});

test("withProviderGate never resends a request that already produced content", async () => {
  const clock = testClock();
  const gate = createProviderGate({ timings: timings(), now: clock.now, sleep: clock.sleep });
  const attempts: number[] = [];
  const streamModels = {
    streamSimple(_model: Model<Api>, _context: Context): AssistantMessageEventStream {
      attempts.push(clock.now());
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message("stop") });
        stream.push({ type: "text_start", contentIndex: 0, partial: message("stop") });
        if (attempts.length === 1) {
          stream.push({ type: "error", reason: "error", error: message("error", "529 overloaded_error: Overloaded") });
          stream.end(message("error", "529 overloaded_error: Overloaded"));
          return;
        }
        stream.push({ type: "done", reason: "stop", message: message("stop") });
        stream.end(message("stop"));
      });
      return stream;
    },
  } as unknown as Models;
  const wrapped = withProviderGate(streamModels, gate);
  const final = await wrapped.streamSimple(MODEL, { messages: [] } as unknown as Context).result();
  assert.equal(final.stopReason, "error", "the failure after content is passed through unchanged");
  await clock.advance(1_060_000);
  assert.equal(attempts.length, 1, "a request that already streamed content is never sent again");
});

test("withProviderGate gives up after its wait budget with a refusal that carries the next try time", async () => {
  const clock = testClock();
  const gate = createProviderGate({ timings: timings({ maxWaits: 2, refuseForMs: 3_000 }), now: clock.now, sleep: clock.sleep });
  const { models, attempts } = scriptedModels(clock.now, () => message("error", "429 rate_limit_error: Too many requests"));
  const wrapped = withProviderGate(models, gate);
  const result = wrapped.streamSimple(MODEL, { messages: [] } as unknown as Context).result();
  // Two gate waits (base 1s, then 2s), then the third failure refuses.
  await clock.advance(1_001_000);
  await clock.advance(1_003_000);
  await clock.advance(1_007_000);
  const final = await result;
  assert.equal(attempts.length, 3, "initial attempt plus two waits");
  assert.equal(final.stopReason, "error");
  assert.match(final.errorMessage ?? "", /rate-limited; the next attempt may start at/);
});

test("ordinary requests after a recovered burst are not spaced", async () => {
  const clock = testClock();
  const gate = createProviderGate({ timings: timings({ releaseSpacingMs: 500 }), now: clock.now, sleep: clock.sleep });
  const first = await gate.begin("mock-provider");
  if (first.kind !== "send") throw new Error("unreachable");
  first.lease.limited("overloaded", undefined);
  const waiter = gate.begin("mock-provider");
  await clock.advance(1_001_000);
  const probe = await waiter;
  if (probe.kind !== "send") throw new Error("unreachable");
  probe.lease.answered();
  // The woken waiter flows now; the next ordinary request right after it is not held back by the spacing.
  const next = await gate.begin("mock-provider");
  assert.equal(next.kind, "send");
  if (next.kind === "send") next.lease.answered();
});

test("tryBegin never waits: it sends into an open window, refuses a closed one with the next allowed try, and one probe at a time", async () => {
  const clock = testClock();
  const gate = createProviderGate({ timings: timings(), now: clock.now, sleep: clock.sleep });
  const open = gate.tryBegin("mock-provider", { labels: { "pivot.role": "executor", "pivot.conversation": 2 } });
  assert.equal(open.kind, "send");
  if (open.kind !== "send") throw new Error("unreachable");
  assert.equal(open.lease.probe, false);
  open.lease.limited("rate-limited", undefined);

  // Closed: the answer is the same refusal `begin` would give a request that cannot wait, and nothing sleeps.
  assert.deepEqual(gate.tryBegin("mock-provider"), { kind: "refuse", nextTryAt: 1_001_000 });

  // The window is open: exactly one caller becomes the probe, and the next tryBegin refuses while it is out.
  await clock.advance(1_001_000);
  const probe = gate.tryBegin("mock-provider");
  assert.equal(probe.kind, "send");
  if (probe.kind !== "send") throw new Error("unreachable");
  assert.equal(probe.lease.probe, true);
  assert.deepEqual(gate.tryBegin("mock-provider"), { kind: "refuse", nextTryAt: 1_001_000 });

  // A waiter that sat through the window is released by the probe's answer, spaced as every recovery is.
  const waiting = gate.begin("mock-provider");
  probe.lease.answered();
  const first = await waiting;
  assert.equal(first.kind, "send");
  if (first.kind !== "send") throw new Error("unreachable");

  // An aborted tryBegin sends nothing.
  const abort = new AbortController();
  abort.abort();
  assert.deepEqual(gate.tryBegin("mock-provider", { signal: abort.signal }), { kind: "aborted" });
});

test("setNotice replaces the gate's listener, so a host that built the gate can hand it over before the core knows its runtime", async () => {
  const clock = testClock();
  const notices: ProviderLimitNotice[] = [];
  const gate = createProviderGate({ timings: timings(), now: clock.now, sleep: clock.sleep });
  gate.setNotice((notice) => notices.push(notice));
  const first = await gate.begin("mock-provider");
  if (first.kind !== "send") throw new Error("unreachable");
  first.lease.limited("overloaded", undefined);
  first.lease.answered();
  assert.deepEqual(notices.map((notice) => notice.kind), ["limited"]);
  gate.setNotice((notice) => notices.push(notice));
  const second = await gate.begin("magpie");
  if (second.kind !== "send") throw new Error("unreachable");
  second.lease.limited("rate-limited", undefined);
  assert.deepEqual(notices.map((notice) => notice.kind), ["limited", "limited"]);
  assert.equal(notices[1]?.provider, "magpie");
});
