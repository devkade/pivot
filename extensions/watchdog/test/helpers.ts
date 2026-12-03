import type { ExtensionHandle, SourceContext, TicketSnapshot } from "@pivot/extension-api";
import { createWatchdog, type WatchdogConfig, type WatchdogEvent, type WatchdogTestHooks } from "../src/index.ts";
import { createDedupingReceive, createFakeReader, createManualClock, type FakeReader, type ManualClock } from "../src/testing.ts";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const STALL = 1_800_000;
// Behaviour tests drive tick() by hand; the timer interval is far beyond any advance.
export const NO_TIMER = 1_000 * HOUR;

export function ticket(id: string, extra: Partial<TicketSnapshot> = {}): TicketSnapshot {
  const startedAt = extra.startedAt ?? Date.now();
  return { ticketId: id, stage: "open", startThread: `discord:t-${id}`, brief: `brief ${id}`, assignments: 1, startedAt, openingAt: startedAt, openingAfter: null, ...extra };
}

export function readOnlyContext(onCall: (what: string) => void = () => {}): SourceContext {
  return {
    core: {
      report: async () => {
        onCall("report");
        throw new Error("no authority to report");
      },
    },
    cursors: {
      list: async () => {
        onCall("cursors.list");
        return [];
      },
      seed: async () => {
        onCall("cursors.seed");
      },
    },
  } as unknown as SourceContext;
}

export interface Rig {
  clock: ManualClock;
  reader: FakeReader;
  rx: ReturnType<typeof createDedupingReceive>;
  events: WatchdogEvent[];
  receiveCalls: () => number;
  start(config?: Partial<WatchdogConfig>, hooks?: WatchdogTestHooks): Promise<{ wd: ReturnType<typeof createWatchdog>; handle: ExtensionHandle }>;
}

export function rig(): Rig {
  // R-CLOCK: start at the real time base, advance by whole minutes or hours.
  const clock = createManualClock(Date.now());
  const reader = createFakeReader();
  const rx = createDedupingReceive();
  const events: WatchdogEvent[] = [];
  let calls = 0;
  const receive = async (t: Parameters<typeof rx.receive>[0]) => {
    calls += 1;
    await rx.receive(t);
  };
  return {
    clock,
    reader,
    rx,
    events,
    receiveCalls: () => calls,
    async start(config = {}, hooks) {
      const wd = createWatchdog({ reader, clock, config: { entry: "main", tickMs: NO_TIMER, ...config }, onEvent: (e) => events.push(e), hooks });
      const handle = (await wd.start(receive, readOnlyContext())) as ExtensionHandle;
      return { wd, handle };
    },
  };
}

// A Ticket the Watchdog watches. Its Start Thread counts as heard from by default, which is the ordinary Ticket: Main
// answers in it the moment it is created, so a fixture that cares about other findings does not also raise the silent
// one. `silent: true` is the case this build added: nothing was ever posted in the new Ticket's Thread.
export function addTicket(r: Rig, t: TicketSnapshot, options: { readonly silent?: boolean } = {}): TicketSnapshot {
  r.reader.tickets.push(t);
  r.reader.threads.add(t.startThread);
  if (options.silent === true) r.reader.lastPost.delete(t.startThread);
  else r.reader.lastPost.set(t.startThread, { order: "1", postedAt: r.clock.now() });
  return t;
}

// Parses the machine-consumed \`key: value\` lines of a notice.
export function noticeFields(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^([a-z_]+): (.*)$/.exec(line);
    if (m !== null) out[m[1]!] = m[2]!;
  }
  return out;
}

export function withTimeout<T>(promise: Promise<T>, ms = 2_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
