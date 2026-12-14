import { CoreError } from "./errors.ts";

// A person-facing cadence, shared by both tools and persisted across Ticket periods. The accepted Report commit owns
// this timestamp; a refused attempt neither consumes the window nor advances the watchdog's progress latch.
export const PROGRESS_MIN_INTERVAL_MS = 3 * 60_000;

/**
 * When the Ticket next accepts a limited progress Report (epoch ms), or `undefined` when it accepts one now. The tools
 * and the refusal read the same window, so the model is told the time it would wait instead of finding it by refusal.
 */
export function nextProgressAt(lastAcceptedAt: number | undefined, now: number): number | undefined {
  if (lastAcceptedAt === undefined) return undefined;
  const next = lastAcceptedAt + PROGRESS_MIN_INTERVAL_MS;
  return now < next ? next : undefined;
}

/** The window a limited progress Report would wait out, or a refusal that names the seconds and the recorded outcome. */
export function checkProgressRate(lastAcceptedAt: number | undefined, now: number): void {
  const next = nextProgressAt(lastAcceptedAt, now);
  if (next === undefined) return;
  const seconds = Math.ceil((next - now) / 1000);
  throw new CoreError(
    "invalid_input",
    `progress refused: ${seconds} seconds remain in this Ticket's three-minute interval; nothing was recorded and nothing was relayed. Next progress allowed in ${seconds} s. Keep working; do not retry before the interval ends. Questions and non-progress reports are not limited.`,
  );
}

