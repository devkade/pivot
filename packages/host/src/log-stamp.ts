// The time at the head of every host and supervisor log line, on the machine's own clock with its numeric offset
// (`2026-11-19T22:33:48.450+09:00`), so the log reads like the clock beside it and still parses back to the instant.
// It reads the process zone (the OS's, or TZ when set) and not the `timeZone` setting: the supervisor and the first
// lines of a start are written before any settings file is read. Node only, so the supervisor can import it.

const pad = (value: number, width = 2): string => String(value).padStart(width, "0");

export function logStamp(date: Date = new Date()): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const minutes = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}
