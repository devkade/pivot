// Event loop delay and SQLite write contention as metrics (#695). An incident that looked like a slow phase tail
// (`pi.generation prepare` once ran 1,676 s) had no lag or lock number behind it: the log held no `SQLITE_BUSY` line, so
// investigators guessed from phase durations. These two recorders give them the number: how long the process's event
// loop was late, and how long Durable's SQLite commits took and whether another writer held the file.
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Storage } from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";

/** The peak event loop delay of one sampling window, in milliseconds. */
export const EVENT_LOOP_DELAY_METRIC = "pivot.event_loop.delay";
/** The 99th percentile event loop delay of one sampling window, in milliseconds. */
export const EVENT_LOOP_P99_METRIC = "pivot.event_loop.delay.p99";
/** Sampling windows whose peak event loop delay reached `STALL_MS`. */
export const EVENT_LOOP_STALLS_METRIC = "pivot.event_loop.stalls";
/** One Durable SQLite commit's duration in milliseconds, by outcome. */
export const SQLITE_COMMIT_METRIC = "pivot.sqlite.commit.duration";
/** Commits another writer blocked until SQLite refused them. */
export const SQLITE_BUSY_METRIC = "pivot.sqlite.busy";

/** An interval whose peak event loop delay is at or past this many milliseconds counts as a stall. */
export const STALL_MS = 100;
// How often the monitor records one window, not a tunable: a handful of rows a minute, enough to see a stall.
const SAMPLE_EVERY_MS = 10_000;
const BUCKETS_MS = [1, 5, 10, 50, 100, 250, 1000, 5000];

/** One sampling window's event loop delay, in milliseconds: its peak and its 99th percentile. */
export interface DelaySample {
  readonly maxMs: number;
  readonly p99Ms: number;
  reset(): void;
}

/** Node's own event loop delay histogram as a sampler (`monitorEventLoopDelay`), enabled until `disable`. */
function nodeSampler(): DelaySample & { disable(): void } {
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  return {
    get maxMs(): number {
      return histogram.max / 1e6;
    },
    get p99Ms(): number {
      return histogram.percentile(99) / 1e6;
    },
    reset(): void {
      histogram.reset();
    },
    disable(): void {
      histogram.disable();
    },
  };
}

/** The running monitor: sample one window early (for tests), and stop the timer and the sampler. */
export interface EventLoopMonitor {
  /** Record the window that just ended, then start a fresh one; the interval calls this, tests call it directly. */
  sample(): void;
  stop(): void;
}

/**
 * Record the process's event loop delay every window as `pivot.event_loop.delay` (peak, ms), `pivot.event_loop.delay.p99`
 * and a `pivot.event_loop.stalls` count. A test passes its own sampler so it records without waiting on the clock.
 */
export function startEventLoopMonitor(telemetry: TelemetryContext, options: { intervalMs?: number; sampler?: DelaySample } = {}): EventLoopMonitor {
  const metrics = telemetry.metrics;
  const delay = metrics?.histogram(EVENT_LOOP_DELAY_METRIC, { description: "Peak event loop delay of one sampling window.", unit: "ms", boundaries: BUCKETS_MS });
  const p99 = metrics?.histogram(EVENT_LOOP_P99_METRIC, { description: "99th percentile event loop delay of one sampling window.", unit: "ms", boundaries: BUCKETS_MS });
  const stalls = metrics?.counter(EVENT_LOOP_STALLS_METRIC, { description: "Sampling windows whose peak event loop delay reached the stall threshold.", unit: "window" });
  let sampler: DelaySample;
  let owned: { disable(): void } | undefined;
  if (options.sampler === undefined) {
    const made = nodeSampler();
    sampler = made;
    owned = made;
  } else {
    sampler = options.sampler;
  }
  const sample = (): void => {
    const maxMs = sampler.maxMs;
    const p99Ms = sampler.p99Ms;
    sampler.reset();
    if (Number.isFinite(maxMs) && maxMs >= 0) delay?.record(maxMs);
    if (Number.isFinite(p99Ms) && p99Ms >= 0) p99?.record(p99Ms);
    if (Number.isFinite(maxMs) && maxMs >= STALL_MS) stalls?.add(1);
  };
  // Timers never keep the process alive for a metric.
  const timer = setInterval(sample, options.intervalMs ?? SAMPLE_EVERY_MS);
  timer.unref();
  let stopped = false;
  return {
    sample,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      owned?.disable();
    },
  };
}

/** A storage error another writer caused: the busy timeout ran out, or SQLite itself reported the lock. */
export function isBusyError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /database is locked|database table is locked|SQLITE_BUSY|busy/i.test(text);
}

/**
 * Time Durable's SQLite commits as `pivot.sqlite.commit.duration` (ms, by outcome) and count the ones another writer
 * blocked as `pivot.sqlite.busy`. Everything else on the storage passes through unchanged: the wrapper only reads.
 */
export function observeStorage(storage: Storage, telemetry: TelemetryContext): Storage {
  const metrics = telemetry.metrics;
  const duration = metrics?.histogram(SQLITE_COMMIT_METRIC, {
    description: "One Durable SQLite commit: the busy wait and the transaction together.",
    unit: "ms",
    boundaries: [1, 5, 10, 50, 100, 500, 1000, 5000],
  });
  const busy = metrics?.counter(SQLITE_BUSY_METRIC, { description: "Storage commits another writer blocked until SQLite refused them.", unit: "commit" });
  return new Proxy(storage, {
    get(target, property) {
      if (property === "commit") {
        return async (batches: Parameters<Storage["commit"]>[0], receive: Parameters<Storage["commit"]>[1], context: Parameters<Storage["commit"]>[2]) => {
          const began = performance.now();
          try {
            const result = await target.commit(batches, receive, context);
            duration?.record(performance.now() - began, { outcome: result.kind });
            return result;
          } catch (error) {
            duration?.record(performance.now() - began, { outcome: "error" });
            if (isBusyError(error)) busy?.add(1);
            throw error;
          }
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
