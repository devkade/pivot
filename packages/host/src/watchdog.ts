import type { Receipt, RunningPivot, S4Core, TicketView } from "@pivot/core";
import { threadKey, type PluginHandle, type Receive, type SourceContext, type WatchdogPlugin } from "@pivot/plugin-sdk";
import type { ReceiptSnapshot, TicketSnapshot, WatchdogReader } from "@pivot/plugin-watchdog";

export type WatchdogFactory = (reader: WatchdogReader) => WatchdogPlugin;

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

export function attachWatchdogs(running: RunningPivot, factories: readonly WatchdogFactory[], onError: (error: unknown) => void): void {
  for (const factory of factories) {
    let plugin: WatchdogPlugin;
    try {
      plugin = factory(watchdogReaderOf(running.core));
    } catch (error) {
      onError(error);
      continue;
    }
    void startWatchdog(plugin, running, onError);
  }
}

async function startWatchdog(plugin: WatchdogPlugin, running: RunningPivot, onError: (error: unknown) => void): Promise<void> {
  const receive: Receive = async (trigger) => {
    await running.core.receive(trigger);
  };
  const handle = await Promise.resolve()
    .then(() => plugin.start(receive, readOnlySourceContext()))
    .then((result): PluginHandle | undefined => result || undefined)
    .catch((error: unknown) => {
      onError(error);
      return undefined;
    });
  if (!handle) return;
  void running.closed.then(() =>
    Promise.resolve()
      .then(() => handle.stop())
      .catch(onError),
  );
}
