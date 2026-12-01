import type { Clock, HealthEntry, Receive, TicketSnapshot, Trigger, WatchdogReader } from "@pivot/extension-api";

export interface ManualClock extends Clock {
  // Moves time forward and runs every interval callback that falls due, in time order, synchronously.
  advance(ms: number): void;
  pending(): number;
}

export function createManualClock(startMs: number): ManualClock {
  let now = startMs;
  const timers = new Set<{ next: number; ms: number; fn: () => void }>();
  return {
    now: () => now,
    every(ms, fn) {
      const timer = { next: now + ms, ms, fn };
      timers.add(timer);
      return { cancel: () => void timers.delete(timer) };
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let due: { next: number; ms: number; fn: () => void } | undefined;
        for (const t of timers) if (t.next <= target && (due === undefined || t.next < due.next)) due = t;
        if (due === undefined) break;
        now = due.next;
        due.next += due.ms;
        due.fn();
      }
      now = target;
    },
    pending: () => timers.size,
  };
}

// Mirrors the core's Trigger dedupe by (source.entry, triggerId).
export function createDedupingReceive(): {
  receive: Receive;
  accepted: Trigger[];
  duplicates: Trigger[];
  failNext(error: unknown): void;
} {
  const seen = new Set<string>();
  const accepted: Trigger[] = [];
  const duplicates: Trigger[] = [];
  const failures: unknown[] = [];
  return {
    accepted,
    duplicates,
    failNext: (error) => void failures.push(error),
    async receive(trigger) {
      if (failures.length > 0) throw failures.shift();
      const key = JSON.stringify([trigger.source.entry, trigger.triggerId]);
      if (seen.has(key)) {
        duplicates.push(trigger);
        return;
      }
      seen.add(key);
      accepted.push(trigger);
    },
  };
}

export type ReaderOp = "health" | "openTickets" | "thread";

export interface FakeReader extends WatchdogReader {
  tickets: TicketSnapshot[];
  board: HealthEntry[];
  threads: Set<string>;
  lastPost: Map<string, { order: string; postedAt: number }>;
  readonly calls: ReaderOp[];
  failNext(op: ReaderOp, error?: unknown): void;
  // Holds the next call of `op` until release() is called; `entered` resolves when that call starts.
  gate(op: ReaderOp): { entered: Promise<void>; release(): void };
}

export function createFakeReader(): FakeReader {
  const failures = new Map<ReaderOp, unknown[]>();
  const gates = new Map<ReaderOp, { enter: () => void; wait: Promise<void> }>();
  async function call<T>(op: ReaderOp, value: () => T): Promise<T> {
    reader.calls.push(op);
    const gate = gates.get(op);
    if (gate !== undefined) {
      gates.delete(op);
      gate.enter();
      await gate.wait;
    }
    const queued = failures.get(op);
    if (queued !== undefined && queued.length > 0) throw queued.shift();
    return value();
  }
  const reader: FakeReader = {
    tickets: [],
    board: [],
    threads: new Set(),
    lastPost: new Map(),
    calls: [],
    failNext(op, error = new Error(`fake ${op} failure`)) {
      const list = failures.get(op) ?? [];
      list.push(error);
      failures.set(op, list);
    },
    gate(op) {
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((r) => (enter = r));
      const wait = new Promise<void>((r) => (release = r));
      gates.set(op, { enter, wait });
      return { entered, release };
    },
    health: () => call("health", () => [...reader.board]),
    openTickets: () => call("openTickets", () => [...reader.tickets]),
    thread: (key) => call("thread", () => threadSnapshot(reader, key)),
  };
  return reader;
}

function threadSnapshot(reader: FakeReader, key: string) {
  if (!reader.threads.has(key)) return undefined;
  const post = reader.lastPost.get(key);
  return post === undefined ? { tickets: [], lastMessageAt: 0 } : { tickets: [], lastMessageAt: post.postedAt, lastMessageOrder: post.order };
}
