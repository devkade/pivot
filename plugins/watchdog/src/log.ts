import type { WatchdogEvent } from "./watchdog.ts";

const READ_FAILURE_LOG_INTERVAL_MS = 300_000;

export interface LogSink {
  log(line: string): void;
  error(line: string): void;
}

// One logger per Watchdog: it keeps the read-failure rate limit. Lines never carry the error's message, only its class.
export function watchdogEventLogger(sink: LogSink = console, now: () => number = Date.now): (event: WatchdogEvent) => void {
  let lastReadFailureLogAt = Number.NEGATIVE_INFINITY;
  const stamp = (line: string): string => `${new Date(now()).toISOString()} ${line}`;
  return (event) => {
    switch (event.type) {
      case "raised":
        sink.log(stamp(`pivot: watchdog raised ${event.id}`));
        return;
      case "read-failed": {
        const at = now();
        if (at - lastReadFailureLogAt < READ_FAILURE_LOG_INTERVAL_MS) return;
        lastReadFailureLogAt = at;
        sink.error(stamp(`pivot: watchdog read failed (${event.error instanceof Error ? event.error.name : "non-Error value"})`));
        return;
      }
      case "receive-failed":
        sink.error(stamp(`pivot: watchdog receive failed for ${event.id} (${event.phase})`));
        return;
      case "skipped-unknown-thread":
        sink.log(stamp(`pivot: watchdog skipped ${event.id}: unknown thread ${event.threadKey}`));
        return;
      case "skipped-no-notify-thread":
        sink.log(stamp(`pivot: watchdog skipped ${event.id}: no notify thread`));
        return;
      default:
        return;
    }
  };
}
