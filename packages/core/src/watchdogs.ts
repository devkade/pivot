import {
  threadKey,
  type ExtensionHandle,
  type Receive,
  type ReceiptSnapshot,
  type SourceContext,
  type TicketSnapshot,
  type WatchdogFactory,
  type WatchdogExtension,
  type WatchdogReader,
} from "@pivot/extension-api";
import type { Receipt, S4Core, TicketView } from "./api.ts";

// A Watchdog's scoped read of the core API: four reads, narrowed to the snapshots the extension-api names. It holds no
// write path and no full TicketView.
export function watchdogReaderOf(core: Pick<S4Core, "read">): WatchdogReader {
  return {
    health: () => core.read({ kind: "health" }),
    async openTickets() {
      const tickets = await core.read({ kind: "open-tickets" });
      return tickets.map(ticketSnapshot);
    },
    async thread(key) {
      const view = await core.read({ kind: "thread", threadKey: threadKey(key) });
      return view === undefined ? undefined : { tickets: view.tickets };
    },
    async receipt(messageId) {
      const receipt = await core.read({ kind: "receipt", messageId });
      return receipt === undefined ? undefined : receiptSnapshot(receipt);
    },
  };
}

function ticketSnapshot(ticket: TicketView): TicketSnapshot {
  const report = ticket.latestReport;
  return {
    ticketId: ticket.ticketId,
    displayId: ticket.displayId,
    stage: ticket.stage,
    startThread: ticket.startThread,
    brief: ticket.brief,
    assignments: ticket.assignments,
    ...(report ? { latestReport: { state: report.state, text: report.text, receivedAt: report.receivedAt } } : {}),
  };
}

function receiptSnapshot(receipt: Receipt): ReceiptSnapshot {
  return {
    messageId: receipt.messageId,
    threadKey: receipt.threadKey,
    status: receipt.status,
    attempts: receipt.attempts,
    updatedAt: receipt.updatedAt,
  };
}

// What a Watchdog gets as its SourceContext: it observes and may raise a Trigger, but may not report or keep cursors.
export function readOnlySourceContext(): SourceContext {
  return {
    core: {
      report: async () => {
        throw new Error("the Watchdog has no authority to report");
      },
    },
    cursors: {
      list: async () => [],
      seed: async () => {},
    },
  };
}

export interface WatchdogHost {
  readonly core: Pick<S4Core, "read" | "receive">;
  // Settles when the session ends, either way; the Watchdogs stop then.
  readonly closed: Promise<unknown>;
  readonly factories: readonly WatchdogFactory[];
  readonly onError: (error: unknown) => void;
}

export interface RunningWatchdogs {
  // Stops every Watchdog this start built, once; the session's close calls it too. Resolves after each start settled.
  stop(): Promise<void>;
}

// Builds and starts each Watchdog for one open. A factory that throws, a start that rejects, or a stop that rejects
// reaches onError and never keeps the others from running.
export function startWatchdogs(host: WatchdogHost): RunningWatchdogs {
  const starts: Promise<ExtensionHandle | undefined>[] = [];
  for (const factory of host.factories) {
    let extension: WatchdogExtension;
    try {
      extension = factory(watchdogReaderOf(host.core));
    } catch (error) {
      host.onError(error);
      continue;
    }
    starts.push(startWatchdog(extension, host));
  }
  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopped ??= (async () => {
      for (const handle of await Promise.all(starts)) {
        if (handle) await Promise.resolve().then(() => handle.stop()).catch(host.onError);
      }
    })();
    return stopped;
  };
  void host.closed.then(stop, stop);
  return { stop };
}

async function startWatchdog(extension: WatchdogExtension, host: WatchdogHost): Promise<ExtensionHandle | undefined> {
  const receive: Receive = async (trigger) => {
    await host.core.receive(trigger);
  };
  return Promise.resolve()
    .then(() => extension.start(receive, readOnlySourceContext()))
    .then((result): ExtensionHandle | undefined => result || undefined)
    .catch((error: unknown) => {
      host.onError(error);
      return undefined;
    });
}
