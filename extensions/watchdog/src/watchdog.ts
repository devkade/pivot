import {
  postIsAfter,
  systemClock,
  type Clock,
  type HealthEntry,
  type ExtensionHandle,
  type Receive,
  type SourceContext,
  type TicketSnapshot,
  type WatchdogExtension,
  type WatchdogReader,
} from "@pivot/extension-api";
import { resolveConfig, type WatchdogConfig } from "./config.ts";
import { detectConnection, detectSilentTickets, detectStalled, firstSeenKey, type Finding } from "./detect.ts";
import { triggerOf } from "./notice.ts";

export type WatchdogEvent =
  | { readonly type: "tick-done"; readonly findings: number; readonly raised: number; readonly deferred: number }
  | { readonly type: "tick-skipped-busy" }
  | { readonly type: "read-failed"; readonly error: unknown }
  | { readonly type: "raised"; readonly id: string; readonly result: "received" }
  // phase "after-accept": the Trigger was taken (and the id marked raised) but afterRaise threw.
  | { readonly type: "receive-failed"; readonly id: string; readonly error: unknown; readonly phase: "before-accept" | "after-accept" }
  | { readonly type: "skipped-unknown-thread"; readonly id: string; readonly threadKey: string }
  | { readonly type: "skipped-no-notify-thread"; readonly id: string };

export interface WatchdogTestHooks {
  beforeRaise?(finding: Finding): void | Promise<void>;
  afterRaise?(finding: Finding): void | Promise<void>;
}

export interface WatchdogOptions {
  readonly reader: WatchdogReader;
  readonly config?: Partial<WatchdogConfig>;
  readonly clock?: Clock;
  readonly onEvent?: (event: WatchdogEvent) => void;
  readonly hooks?: WatchdogTestHooks;
}

export interface TickSummary {
  readonly status: "done" | "busy" | "read-failed";
  readonly findings: number;
  readonly raised: readonly string[];
}

export interface Watchdog extends WatchdogExtension {
  tick(): Promise<TickSummary>;
  health(): readonly HealthEntry[];
}

const KIND_ORDER = { connection: 0, "stalled-ticket": 1, "ticket-silent": 2 } as const;

// A shared Thread can already have posts from older work. A missing Thread is not evidence of silence.
async function heardTickets(reader: WatchdogReader, open: readonly TicketSnapshot[]): Promise<Set<string>> {
  const heard = new Set<string>();
  for (const ticket of open) {
    if (ticket.openingAt === undefined) continue;
    const thread = await reader.thread(ticket.startThread);
    if (ticket.openingFallbackSent === true || thread === undefined || postIsAfter(thread.lastMessageOrder, ticket.openingAfter)) heard.add(ticket.ticketId);
  }
  return heard;
}

export function createWatchdog(options: WatchdogOptions): Watchdog {
  const config = resolveConfig(options.config);
  const clock = options.clock ?? systemClock;
  const { reader, hooks = {} } = options;
  const emit = (event: WatchdogEvent): void => options.onEvent?.(event);
  const firstSeen = new Map<string, number>();
  const raised = new Set<string>();
  let receive: Receive | undefined;
  let startedAt = 0;
  let timer: { cancel(): void } | undefined;
  let inFlight: Promise<TickSummary> | undefined;
  let stopped = false;
  let lastStatus: TickSummary["status"] | undefined;
  let lastTickAt = 0;
  let lastUnknownThreads = 0;

  async function runTick(take: Receive): Promise<TickSummary> {
    const now = clock.now();
    let findings: Finding[];
    let open: readonly TicketSnapshot[] = [];
    try {
      const board = await reader.health();
      open = (await reader.openTickets()).filter((t) => config.watchStages.includes(t.stage));
      const heard = await heardTickets(reader, open);
      const live = new Set<string>();
      for (const ticket of open) {
        if (ticket.latestReport !== undefined) continue;
        const key = firstSeenKey(ticket);
        live.add(key);
        if (!firstSeen.has(key)) firstSeen.set(key, now);
      }
      for (const key of [...firstSeen.keys()]) if (!live.has(key)) firstSeen.delete(key);
      const timing = { now, startedAt };
      findings = [
        ...detectConnection(board, { ...timing, ...config }),
        ...detectStalled(open, { ...timing, ...config, firstSeen }),
        ...detectSilentTickets(open, { ...timing, ...config, threadHeard: (ticket) => heard.has(ticket.ticketId) }),
      ];
    } catch (error) {
      emit({ type: "read-failed", error });
      return { status: "read-failed", findings: 0, raised: [] };
    }
    findings.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const found = new Set(findings.map((f) => f.id));
    const todo: Finding[] = [];
    for (const finding of findings) {
      if (raised.has(finding.id)) continue;
      if (finding.threadKey === undefined) {
        emit({ type: "skipped-no-notify-thread", id: finding.id });
        continue;
      }
      todo.push(finding);
    }
    // Only a candidate whose Thread exists takes the budget: an unknown one is skipped every tick until its Thread
    // appears, so counting it would let a few of them hold every slot and starve the notices behind them.
    const done: string[] = [];
    let taken = 0;
    let unknownThreads = 0;
    for (const finding of todo) {
      if (taken >= Math.floor(config.maxNoticesPerTick)) break; // Preserve the old slice limit for direct callers.
      const key = finding.threadKey as string;
      try {
        if ((await reader.thread(key)) === undefined) {
          unknownThreads += 1;
          emit({ type: "skipped-unknown-thread", id: finding.id, threadKey: key });
          continue;
        }
      } catch (error) {
        emit({ type: "read-failed", error });
        return { status: "read-failed", findings: findings.length, raised: done };
      }
      taken += 1;
      let accepted = false;
      try {
        await hooks.beforeRaise?.(finding);
        await take(triggerOf(finding, { entry: config.entry, now: clock.now(), timeZone: config.timeZone }));
        accepted = true;
        raised.add(finding.id);
        done.push(finding.id);
        emit({ type: "raised", id: finding.id, result: "received" });
        await hooks.afterRaise?.(finding);
      } catch (error) {
        emit({ type: "receive-failed", id: finding.id, error, phase: accepted ? "after-accept" : "before-accept" });
      }
    }
    // One notice per silence: a stalled finding's id names the silence (`findings`, detect.ts), so a Ticket that is still
    // watched keeps that id raised even when the finding drops out for a tick (a run that starts and ends between two
    // ticks is the same silence). A new Report, entry or Assignment starts a new silence with a new id.
    const watched = new Set(open.map((ticket) => ticket.ticketId));
    for (const id of [...raised]) {
      if (found.has(id)) continue;
      if (id.startsWith("stalled:") && watched.has(id.split(":")[1] ?? "")) continue;
      raised.delete(id);
    }
    lastUnknownThreads = unknownThreads;
    emit({ type: "tick-done", findings: findings.length, raised: done.length, deferred: todo.length - taken - unknownThreads });
    return { status: "done", findings: findings.length, raised: done };
  }

  const watchdog: Watchdog = {
    // The Chord table keys this extension by its entry id (compose.ts); this `name` is only the fallback a caller that
    // builds the facet with no entry id of its own would key by (e.g. a test).
    name: "watchdog",
    kind: "watchdog",
    async start(take: Receive, _context: SourceContext): Promise<ExtensionHandle> {
      if (receive !== undefined) throw new Error("the Watchdog was already started");
      receive = take;
      startedAt = clock.now();
      timer = clock.every(config.tickMs, () => {
        void watchdog.tick();
      });
      return {
        async stop() {
          stopped = true;
          timer?.cancel();
          timer = undefined;
          await inFlight;
        },
      };
    },
    tick() {
      if (receive === undefined) return Promise.reject(new Error("the Watchdog is not started"));
      if (stopped) return Promise.resolve({ status: "done", findings: 0, raised: [] });
      if (inFlight !== undefined) {
        emit({ type: "tick-skipped-busy" });
        return Promise.resolve({ status: "busy", findings: 0, raised: [] });
      }
      const run = runTick(receive).then((summary) => {
        lastStatus = summary.status;
        lastTickAt = clock.now();
        return summary;
      });
      inFlight = run.finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
    health() {
      if (lastStatus === undefined) return [];
      const skipped = lastStatus === "done" ? lastUnknownThreads : 0;
      const status = lastStatus === "read-failed" || skipped > 0 ? "degraded" : "ok";
      return [{ key: "tick", status, ...(skipped > 0 ? { detail: `${skipped} notice(s) skipped: unknown Thread` } : {}), updatedAt: lastTickAt }];
    },
  };
  return watchdog;
}
