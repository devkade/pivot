import type { RunningPivot } from "@pivot/core";
import { PersonError } from "@pivot/extension-api";

// What may be logged about a failure: the message of a PersonError (written for the person, free of secrets), else only the error's name.
export function describeFailure(error: unknown): string {
  if (error instanceof PersonError) return error.message;
  return error instanceof Error ? error.name : "error";
}

export interface Backoff {
  readonly initialMs: number;
  readonly maxMs: number;
  // Consecutive failures (open throws or the session ends failed without ever working again) before runPivot rejects.
  readonly maxAttempts: number;
}

export const DEFAULT_BACKOFF: Backoff = { initialMs: 500, maxMs: 30_000, maxAttempts: 10 };
const DEFAULT_HEALTHY_AFTER_MS = 60_000;

export interface RunPivotOptions {
  readonly backoff?: Partial<Backoff>;
  // A deliberate shutdown can report failed cleanup, but must not start another session.
  readonly isClosing?: () => boolean;
  // Injected by tests so no real time passes.
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onOpen?: (running: RunningPivot, attempt: number) => void;
  readonly onFailure?: (error: unknown, attempt: number, delayMs: number) => void;
  readonly healthyAfterMs?: number;
  readonly now?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Opens Pivot and keeps it open. When the session ends { kind: "failed" } (a storage error ends the Harness, S0 E3),
// openOnce runs again: the caller reopens the same storage path with the same registry and models, and the core's
// open resumes the Harness, so in-flight inputs are resubmitted under their fixed requestIds. Nothing here reads a
// task status right after reopen (S0 row 8). { kind: "closed" } (a deliberate close) ends the loop.
export async function runPivot(openOnce: (attempt: number) => Promise<RunningPivot>, options: RunPivotOptions = {}): Promise<void> {
  const backoff = { ...DEFAULT_BACKOFF, ...options.backoff };
  const sleep = options.sleep ?? realSleep;
  const now = options.now ?? Date.now;
  const healthyAfterMs = options.healthyAfterMs ?? DEFAULT_HEALTHY_AFTER_MS;
  let failures = 0;
  for (let attempt = 1; !options.isClosing?.(); attempt++) {
    let end: Awaited<RunningPivot["closed"]>;
    let openedAt: number | undefined;
    try {
      const running = await openOnce(attempt);
      openedAt = now();
      options.onOpen?.(running, attempt);
      end = await running.closed;
    } catch (error) {
      end = { kind: "failed", error };
    }
    if (end.kind === "closed" || options.isClosing?.()) return;
    if (openedAt !== undefined && now() - openedAt >= healthyAfterMs) failures = 0;
    failures++;
    if (failures >= backoff.maxAttempts) {
      throw new Error(`Pivot failed ${failures} times in a row; giving up`, { cause: end.error });
    }
    const delay = Math.min(backoff.maxMs, backoff.initialMs * 2 ** (failures - 1));
    options.onFailure?.(end.error, attempt, delay);
    await sleep(delay);
  }
}
