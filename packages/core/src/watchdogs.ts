import {
  threadKey,
  type ExtensionHandle,
  type Receive,
  type SourceContext,
  type TicketSnapshot,
  type WatchdogFactory,
  type WatchdogExtension,
  type WatchdogReader,
} from "@pivot/extension-api";
import type { S4Core, TicketView } from "./api.ts";
import { CoreError } from "./errors.ts";
import { FROM_WATCHDOG, type InternalReceiveOptions } from "./receive.ts";
import type { RunningPivot } from "./options.ts";

// A Watchdog's scoped read of the core API: three reads, narrowed to the snapshots the extension-api names. It holds no
// write path and no full TicketView.
export function watchdogReaderOf(core: Pick<S4Core, "read">): WatchdogReader {
  return {
    health: () => core.read({ kind: "health" }),
    async openTickets() {
      const tickets = await core.read({ kind: "open-tickets", activity: true });
      return tickets.map(ticketSnapshot);
    },
    async thread(key) {
      const view = await core.read({ kind: "thread", threadKey: threadKey(key) });
      return view === undefined ? undefined : {
        tickets: view.tickets,
        lastMessageAt: view.lastMessageAt,
        ...(view.lastMessageOrder === undefined ? {} : { lastMessageOrder: view.lastMessageOrder }),
      };
    },
  };
}

function ticketSnapshot(ticket: TicketView): TicketSnapshot {
  const report = ticket.latestReport;
  return {
    ticketId: ticket.ticketId,
    displayId: ticket.displayId,
    stage: ticket.stage,
    startThread: ticket.startThread,
    brief: ticket.brief,
    assignments: ticket.assignments,
    ...(ticket.activity?.run !== undefined || ticket.activity?.jobRunning === true ? { executorRunning: true } : {}),
    ...(ticket.activity?.lastActivityAt === undefined ? {} : { lastActivityAt: ticket.activity.lastActivityAt }),
    startedAt: ticket.startedAt,
    ...(ticket.openingAt === undefined ? {} : { openingAt: ticket.openingAt }),
    ...(ticket.openingAfter === undefined ? {} : { openingAfter: ticket.openingAfter }),
    ...(ticket.openingFallbackSent === true ? { openingFallbackSent: true } : {}),
    ...(report ? { latestReport: { state: report.state, text: report.text, receivedAt: report.receivedAt } } : {}),
  };
}

// What a Watchdog gets as its SourceContext: it observes and may raise a Trigger, but may not report, keep cursors, store
// anything or hand a Trigger to a Ticket.
export function readOnlySourceContext(): SourceContext {
  return {
    core: {
      report: async () => {
        throw new Error("the Watchdog has no authority to report");
      },
    },
    cursors: {
      list: async () => [],
      seed: async () => {},
    },
    store: {
      read: async () => {
        throw new Error("the Watchdog has no store");
      },
      commit: async () => {
        throw new Error("the Watchdog has no store");
      },
    },
    deliver: async () => {
      throw new Error("the Watchdog hands no Trigger to a Ticket");
    },
  };
}

interface WatchdogHost {
  readonly core: Pick<S4Core, "read" | "receive">;
  // Settles when the session ends, either way; the Watchdogs stop then.
  readonly closed: Promise<unknown>;
  readonly factories: readonly WatchdogFactory[];
  readonly onError: (error: unknown) => void;
}

interface RunningWatchdogs {
  ready(): Promise<void>;
  // Stops this generation once. Rejects if any cleanup failed or did not finish by its deadline.
  stop(): Promise<void>;
}

type SessionEnd = Awaited<RunningPivot["closed"]>;

export function closeWithWatchdogs(ended: Promise<SessionEnd>, current: () => RunningWatchdogs): Promise<SessionEnd> {
  return ended.then(
    async (end) => {
      try {
        await current().stop();
        return end;
      } catch (error) {
        // Cleanup reports its own errors; a storage failure is still the cause of this session ending.
        return end.kind === "failed" ? end : { kind: "failed", error };
      }
    },
    async (error: unknown) => {
      await current().stop().catch(() => undefined);
      throw error;
    },
  );
}

export async function closeWatchdogs(closed: Promise<SessionEnd>, watchdogs: RunningWatchdogs): Promise<void> {
  const end = await closed;
  // A failed session needs no further error from close() unless Watchdog cleanup also failed.
  await watchdogs.stop().catch(() => {
    if (end.kind === "failed") throw end.error;
  });
}

const WATCHDOG_SHUTDOWN_MS = 10_000;

class WatchdogShutdownTimeout extends Error {
  constructor(name: string, phase: string) {
    super(`Watchdog ${name}: ${phase} timed out during shutdown`);
    this.name = "WatchdogShutdownTimeout";
  }
}

// Builds and starts each Watchdog for one open or reload. Startup failure is reported but does not leave a handle to stop.
export function startWatchdogs(host: WatchdogHost): RunningWatchdogs {
  let stopped: Promise<void> | undefined;
  const receive: Receive = async (trigger) => {
    if (stopped) throw new CoreError("unavailable", "This Watchdog generation has stopped");
    await host.core.receive(trigger, { [FROM_WATCHDOG]: true } as InternalReceiveOptions);
  };
  const report = (error: unknown): void => {
    try {
      host.onError(error);
    } catch {
      // A reporting hook must not change the lifecycle outcome or interrupt another Watchdog's cleanup.
    }
  };
  const cleanups: (() => Promise<void>)[] = [];
  const starts: Promise<unknown>[] = [];
  const failures: unknown[] = [];
  const failedStart = (error: unknown) => {
    failures.push(error);
    report(error);
  };
  for (const factory of host.factories) {
    let extension: WatchdogExtension;
    try {
      extension = factory(watchdogReaderOf(host.core));
    } catch (error) {
      failedStart(error);
      continue;
    }
    const started = Promise.resolve()
      .then(() => extension.start(receive, readOnlySourceContext()))
      .catch(failedStart);
    starts.push(started);
    cleanups.push(() => stopWatchdog(extension.name, started, report));
  }
  const stop = (): Promise<void> => {
    stopped ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled(cleanups.map((cleanup) => cleanup()));
      const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
      if (failures.length > 0) throw new AggregateError(failures, "Watchdog cleanup incomplete");
    });
    return stopped;
  };
  // The session caller observes the same stop result through closed. This automatic trigger owns no second rejection.
  void host.closed.then(stop, stop).catch(() => undefined);
  return {
    stop,
    async ready() {
      const deadline = Promise.withResolvers<never>();
      const timer = setTimeout(() => deadline.reject(new Error("Watchdog startup timed out")), WATCHDOG_SHUTDOWN_MS);
      try {
        await Promise.race([Promise.all(starts), deadline.promise]);
        if (failures.length) throw new AggregateError(failures, "Watchdog startup failed");
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

async function stopWatchdog(name: string, started: Promise<ExtensionHandle | void>, report: (error: unknown) => void): Promise<void> {
  let phase = "start";
  // Keep this continuation after the deadline: a late start still hands us a handle that must be stopped once.
  const cleanup = started
    .then(async (handle) => {
      phase = "stop";
      await handle?.stop();
    })
    .catch((error: unknown) => {
      report(error);
      throw error;
    });
  const deadline = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    const error = new WatchdogShutdownTimeout(name, phase);
    deadline.reject(error);
    report(error);
  }, WATCHDOG_SHUTDOWN_MS);
  try {
    await Promise.race([cleanup, deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
}
