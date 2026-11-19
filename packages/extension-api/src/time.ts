// Rendering an instant for a person: the instant written on one zone's wall clock, with that zone's numeric offset, so
// every time stays a single whitespace-free token and the reader can tell which clock it is on (`2026-11-10T11:26:47.000+09:00`).
// Machine-readable state (the compaction snapshot, the person's JSON) keeps UTC; only the text a person or a model
// reads is rendered this way. The host's log lines carry their own stamp on the machine's zone (host `log-stamp.ts`).

export const DEFAULT_TIME_ZONE = "UTC";

const formatters = new Map<string, Intl.DateTimeFormat>();

// True when Intl knows the zone name. The settings boundary asks this, so a typo stops startup instead of every line.
export function isTimeZone(value: string): boolean {
  if (value === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached !== undefined) return cached;
  const made = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    fractionalSecondDigits: 3,
    timeZoneName: "longOffset",
  });
  formatters.set(timeZone, made);
  return made;
}

/**
 * ISO 8601 of a time in milliseconds since the Unix epoch on `timeZone`'s wall clock, e.g. the same instant in UTC
 * (`2026-11-10T02:26:47.000Z`) and in KST (`2026-11-10T11:26:47.000+09:00`). The default zone gives exactly
 * `Date.prototype.toISOString()`, so a deployment that never sets one renders what it always did. Anything that is not a
 * representable time is `String(ms)`.
 */
export function formatTime(ms: number, timeZone: string = DEFAULT_TIME_ZONE): string {
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return String(ms);
  if (timeZone === DEFAULT_TIME_ZONE) return new Date(ms).toISOString();
  const parts = new Map(formatterOf(timeZone).formatToParts(ms).map((part) => [part.type, part.value]));
  // "GMT+09:00" and "GMT-05:00"; a zone that resolves to no offset is written as UTC's own.
  const offset = (parts.get("timeZoneName") ?? "GMT+00:00").replace(/^GMT/, "") || "+00:00";
  return `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}T${parts.get("hour")}:${parts.get("minute")}:${parts.get("second")}.${parts.get("fractionalSecond")}${offset}`;
}
