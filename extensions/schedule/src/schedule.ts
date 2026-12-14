// The Source itself: a loop of one look at a time, the health a look leaves, and the handle that stops it. It is a
// `trigger` entry and nothing more: a schedule raises Triggers, it has no Channel and reads no Ticket.
import { systemClock, threadKey, type Clock, type ExtensionHandle, type HealthEntry, type Receive, type SourceContext, type ThreadKey, type TriggerAPI } from "@pivot/extension-api";
import { resolveScheduleConfig, type ScheduleConfig } from "./config.ts";
import { emptyScheduleState, readScheduleState, type ScheduleState } from "./store.ts";
import { healthOf, sweepDue, type ScheduleEvent, type SweepSummary } from "./sweep.ts";

/** What the entry hands its Source: its identity, the host's clock and zone, its settings and the notify Thread. */
export interface ScheduleOptions {
  readonly entry: string;
  readonly clock?: Clock;
  // The zone the host gives this entry; a fire's text falls back to it when an item names none.
  readonly timeZone?: string;
  readonly config?: Partial<ScheduleConfig>;
  // The Thread a fire's Trigger carries, from `notify`'s home Thread: the one place a person can answer it.
  readonly notifyThread?: ThreadKey;
  readonly onEvent?: (event: ScheduleEvent) => void;
  // What the entry's other surface needs: the store this Source is given, so the tools write what the look reads.
  readonly onStart?: (store: SourceContext["store"]) => void;
  readonly onStop?: () => void;
}

/** The schedule Source: a `trigger` entry with one look at a time and the health that look leaves. */
export interface Schedule extends TriggerAPI {
  // One look, now: the loop calls it, and a test can too.
  sweep(): Promise<SweepSummary>;
}

/** The schedule Source: a tick that looks at the store, and nothing else. */
export function createSchedule(options: ScheduleOptions): Schedule {
  const config = resolveScheduleConfig({
    entry: options.entry,
    timeZone: options.timeZone ?? "UTC",
    ...(options.notifyThread === undefined ? {} : { notifyThread: options.notifyThread }),
    ...options.config,
  });
  const clock = options.clock ?? systemClock;
  let receive: Receive | undefined;
  let context: SourceContext | undefined;
  let timer: { cancel(): void } | undefined;
  let inFlight: Promise<SweepSummary> | undefined;
  let stopped = false;
  let lastHealth: readonly HealthEntry[] = [];
  // This process's last look, for the clock check: a wall clock that jumped backwards must not fire anything.
  const mark: { lastSweepAtMs?: number } = {};

  async function look(target: Receive, given: SourceContext): Promise<SweepSummary> {
    if (inFlight !== undefined) return inFlight;
    const run = (async () => {
      const summary = await sweepDue(
        {
          receive: target,
          context: given,
          clock,
          entry: config.entry,
          timeZone: config.timeZone,
          threadKey: threadKey(config.notifyThread ?? ""),
          tickMs: config.tickMs,
          maxFiresPerTick: config.maxFiresPerTick,
          catchUpWindowMs: config.catchUpWindowMs,
          maxFiresPerDay: config.maxFiresPerDay,
          maxConsecutiveFailures: config.maxConsecutiveFailures,
          fireJournalSize: config.fireJournalSize,
          endedRetentionDays: config.endedRetentionDays,
          heartbeatMs: config.heartbeatMs,
          ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
          state: mark,
        },
        given.store,
      );
      const stored: ScheduleState = await readScheduleState(given.store).catch(() => emptyScheduleState());
      lastHealth = healthOf(summary, stored, clock.now());
      return summary;
    })();
    inFlight = run.finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }

  return {
    name: "schedule",
    async start(target: Receive, given: SourceContext): Promise<ExtensionHandle> {
      if (stopped || receive !== undefined) throw new Error("the schedule Source was already started");
      if (config.notifyThread === undefined) {
        // A fire must carry a Thread a person can reply to, so an entry without `notify` cannot run at all.
        throw new Error("schedule: settings.notify must name a messenger whose home thread receives the fires");
      }
      receive = target;
      context = given;
      options.onStart?.(given.store);
      timer = clock.every(config.tickMs, () => {
        if (receive !== undefined && context !== undefined) void look(receive, context);
      });
      return {
        get pending() { return inFlight !== undefined; },
        async stop() {
          stopped = true;
          receive = undefined;
          context = undefined;
          options.onStop?.();
          timer?.cancel();
          timer = undefined;
          await inFlight;
        },
      };
    },
    sweep() {
      if (stopped) return Promise.resolve({ status: "done", due: 0, fired: 0 });
      if (receive === undefined || context === undefined) return Promise.reject(new Error("the schedule Source is not started"));
      return look(receive, context);
    },
    health() {
      return lastHealth.length > 0 ? lastHealth : [{ key: "sweep", status: "ok", detail: "no look yet", updatedAt: clock.now() }];
    },
  };
}
