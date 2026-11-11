import type { ExtensionHandle, SourceContext, TicketSnapshot } from "@pivot/extension-api";
import { createWatchdog, type WatchdogConfig, type WatchdogEvent, type WatchdogTestHooks } from "../src/index.ts";
import { createDedupingReceive, createFakeReader, createManualClock, type FakeReader, type ManualClock } from "../src/testing.ts";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const STALL = 1_800_000;
// Behaviour tests drive tick() by hand; the timer interval is far beyond any advance.
export const NO_TIMER = 1_000 * HOUR;

export function ticket(id: string, extra: Partial<TicketSnapshot> = {}): TicketSnapshot {
  return { ticketId: id, stage: "open", startThread: `discord:t-${id}`, brief: `brief ${id}`, assignments: 1, ...extra };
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
      const wd = createWatchdog({ reader, clock, config: { instance: "main", tickMs: NO_TIMER, ...config }, onEvent: (e) => events.push(e), hooks });
      const handle = (await wd.start(receive, readOnlyContext())) as ExtensionHandle;
      return { wd, handle };
    },
  };
}

export function addTicket(r: Rig, t: TicketSnapshot): TicketSnapshot {
  r.reader.tickets.push(t);
  r.reader.threads.add(t.startThread);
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
