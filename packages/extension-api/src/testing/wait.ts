// One way for a test to wait. Each test file had grown its own poll loop or timeout race, each with its own deadline
// and poll step; under load those copies were where the "timed out waiting" failures came from, and changing how long
// a test may wait meant finding all of them. A test waits for a condition or a promise, never for a fixed time.

/** How long a test waits by default before it fails. A caller passes its own only for a story that is longer. */
export const WAIT_MS = 20_000;
const POLL_MS = 10;

export interface WaitOptions {
  /** The deadline in ms; `WAIT_MS` when absent. */
  readonly ms?: number;
  /** How often to re-check when nothing wakes the wait early; `Infinity` re-checks only when woken. */
  readonly pollMs?: number;
  /**
   * Subscribes to whatever changes the condition (a span ending, a file written, a message posted) so the wait
   * re-checks at once instead of at the next poll. Returns the unsubscribe.
   */
  readonly wake?: (recheck: () => void) => () => void;
}

function timedOut(what: string, ms: number): Error {
  return new Error(`timed out waiting for ${what} (${ms} ms)`);
}

/** Settles with `promise`, or fails naming `what` once `ms` have passed. */
export function within<T>(promise: Promise<T>, what: string, ms: number = WAIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timedOut(what, ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// One poll step: ends after `pollMs`, or earlier through the `done` it hands to `expose`. `Infinity` waits for `done`
// alone (setTimeout would read it as 1 ms); the wait's finally calls it last.
function pause(pollMs: number, expose: (done: () => void) => void): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = Number.isFinite(pollMs) ? setTimeout(done, pollMs) : undefined;
    function done(): void {
      clearTimeout(timer);
      resolve();
    }
    expose(done);
  });
}

/** Resolves with the first value `read` returns that is not undefined. */
export async function waitForValue<T>(read: () => T | undefined | Promise<T | undefined>, what: string, options: WaitOptions = {}): Promise<T> {
  const ms = options.ms ?? WAIT_MS;
  // A wake that lands while `read` runs is kept, so the next check starts at once instead of being lost.
  let woken = false;
  let wakeUp: (() => void) | undefined;
  // Set when the deadline passes, so a loop still inside a slow `read` stops instead of polling on.
  let over = false;
  const unsubscribe = options.wake?.(() => {
    woken = true;
    wakeUp?.();
  });
  const loop = async (): Promise<T> => {
    for (;;) {
      if (over) return new Promise<T>(() => {});
      woken = false;
      const value = await read();
      if (value !== undefined) return value;
      // The deadline is `within`'s alone; this only ends a loop whose wait has already failed.
      if (over) return new Promise<T>(() => {});
      if (woken) continue;
      await pause(options.pollMs ?? POLL_MS, (done) => {
        wakeUp = done;
      });
      wakeUp = undefined;
    }
  };
  try {
    // One deadline over every read and pause: a read that never settles fails the wait too.
    return await within(loop(), what, ms);
  } finally {
    over = true;
    wakeUp?.();
    unsubscribe?.();
  }
}

/** Resolves once `holds` returns true. */
export async function waitUntil(holds: () => boolean | Promise<boolean>, what: string, options: WaitOptions = {}): Promise<void> {
  await waitForValue(async () => ((await holds()) ? true : undefined), what, options);
}

export interface ChangeSignal {
  /** Call wherever the world a wait reads changes. */
  readonly poke: () => void;
  /** Pass as `WaitOptions.wake`. */
  readonly wake: (recheck: () => void) => () => void;
}

/** Wakes every wait subscribed to it; for a test that knows each point where its condition can change. */
export function changeSignal(): ChangeSignal {
  const waiting = new Set<() => void>();
  return {
    poke: () => {
      for (const recheck of [...waiting]) recheck();
    },
    wake: (recheck) => {
      waiting.add(recheck);
      return () => waiting.delete(recheck);
    },
  };
}
