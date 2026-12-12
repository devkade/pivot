// The host log's lines, one per event a look reports. The Watchdog's logger is the pattern: a stamp, a short line, and a
// rate limit on a repeated failure so a broken store cannot fill the log. An error is named by its class, never by its
// message, which may quote stored data.
import type { ScheduleEvent } from "./sweep.ts";

const FAILURE_LOG_INTERVAL_MS = 300_000;

/** Where the log lines go: the host's console in production, a recorder in a test. */
export interface LogSink {
  log(line: string): void;
  error(line: string): void;
}

/** The log lines a schedule entry writes, with one interval per repeating failure. */
export function scheduleEventLogger(sink: LogSink = console, now: () => number = Date.now): (event: ScheduleEvent) => void {
  let lastFailureLogAt = Number.NEGATIVE_INFINITY;
  const stamp = (line: string): string => `${new Date(now()).toISOString()} ${line}`;
  const failure = (line: string): void => {
    const at = now();
    if (at - lastFailureLogAt < FAILURE_LOG_INTERVAL_MS) return;
    lastFailureLogAt = at;
    sink.error(stamp(line));
  };
  return (event) => {
    switch (event.type) {
      case "tick-done":
        sink.log(stamp(`pivot: schedule tick-done active=${event.active} due=${event.due} fired=${event.fired}`));
        return;
      case "fired": {
        const why = event.why === undefined ? "" : ` ${event.why}`;
        const late = Math.floor(event.lateMs / 60_000);
        sink.log(stamp(`pivot: schedule fired ${event.id} ${new Date(event.nominalDueMs).toISOString()} (${event.kind}${why}, missed ${event.missed}, late ${late}m)`));
        return;
      }
      case "ended":
        sink.log(stamp(`pivot: schedule ended ${event.id} (${event.reason})`));
        return;
      case "clock-back":
        sink.log(stamp(`pivot: schedule clock-back (now ${new Date(event.now).toISOString()} < last look ${new Date(event.lastSweepAtMs).toISOString()})`));
        return;
      case "store-failed":
        failure(`pivot: schedule store-failed (${event.error instanceof Error ? event.error.name : "non-Error value"})`);
        return;
      case "fire-failed":
        failure(`pivot: schedule fire-failed ${event.id} (${event.error instanceof Error ? event.error.name : "non-Error value"})`);
        return;
      case "notice-failed":
        failure(`pivot: schedule notice-failed ${event.id} (${event.error instanceof Error ? event.error.name : "non-Error value"})`);
        return;
    }
  };
}
