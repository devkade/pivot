import type { SpanAttributes, TelemetryContext, TelemetrySpan } from "@earendil-works/pi-telemetry";

type OpenSpan = { readonly span: TelemetrySpan; readonly end: () => void };

export interface TicketSpans {
  open(ticketId: string, attributes: SpanAttributes): void;
  close(ticketId: string, outcome: "completed" | "aborted"): Promise<void>;
  closeAll(): Promise<void>;
}

// The Ticket span spans two phases (start and settle), so it is held open by a promise the settle phase resolves.
export function createTicketSpans(telemetry: TelemetryContext): TicketSpans {
  const open = new Map<string, Promise<OpenSpan>>();

  return {
    open(ticketId, attributes) {
      if (open.has(ticketId)) return;
      const started = new Promise<OpenSpan>((resolve) => {
        void telemetry.startSpan({ name: "pivot.ticket", attributes }, (span) => {
          return new Promise<void>((end) => resolve({ span, end }));
        });
      });
      open.set(ticketId, started);
    },

    async close(ticketId, outcome) {
      const pending = open.get(ticketId);
      if (!pending) {
        await telemetry.startSpan({ name: "pivot.ticket", attributes: { ticketId, outcome, reopened: true } }, () => {});
        return;
      }
      open.delete(ticketId);
      const { span, end } = await pending;
      span.setAttributes({ outcome });
      end();
    },

    async closeAll() {
      const all = [...open.values()];
      open.clear();
      for (const pending of all) (await pending).end();
    },
  };
}
