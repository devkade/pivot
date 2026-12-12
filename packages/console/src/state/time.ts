// Ages and clock times as the page says them: an age counts back from now ("방금", "n분 전", "n시간 전", then "어제" or
// the date), an event time is the clock time, with "어제" in front for yesterday. `now` is passed in, so tests fix it.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const dateLabel = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric" });

function isYesterday(date: Date, now: number): boolean {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate();
}

/** How long ago `at` was: minutes and hours first, so a minute before midnight is "방금", never "어제". */
export function ago(at: number | undefined, now: number): string {
  if (!at) return "";
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE_MS) return "방금";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)}분 전`;
  if (elapsed < 24 * HOUR_MS) return `${Math.floor(elapsed / HOUR_MS)}시간 전`;
  const date = new Date(at);
  return isYesterday(date, now) ? "어제" : dateLabel.format(date);
}

/** When `at` happened, as a clock time; "어제" in front when it was yesterday. */
export function clock(at: number | undefined, now: number): string {
  if (!at) return "";
  const date = new Date(at);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return isYesterday(date, now) ? `어제 ${time}` : time;
}

const DAY_MS = 24 * HOUR_MS;

/** How long something took, as a run's own line says it: seconds under a minute, then minutes, hours and days. */
export function duration(ms: number): string {
  const elapsed = Math.max(0, ms);
  if (elapsed < 1_000) return "1초 미만";
  if (elapsed < MINUTE_MS) return `${Math.floor(elapsed / 1_000)}초`;
  if (elapsed < HOUR_MS) {
    const minutes = Math.floor(elapsed / MINUTE_MS);
    const seconds = Math.floor((elapsed % MINUTE_MS) / 1_000);
    return seconds === 0 ? `${minutes}분` : `${minutes}분 ${seconds}초`;
  }
  if (elapsed < DAY_MS) {
    const hours = Math.floor(elapsed / HOUR_MS);
    const minutes = Math.floor((elapsed % HOUR_MS) / MINUTE_MS);
    return minutes === 0 ? `${hours}시간` : `${hours}시간 ${minutes}분`;
  }
  const days = Math.floor(elapsed / DAY_MS);
  const hours = Math.floor((elapsed % DAY_MS) / HOUR_MS);
  return hours === 0 ? `${days}일` : `${days}일 ${hours}시간`;
}
