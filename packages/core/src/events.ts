import type { SourceInstance, ThreadKey } from "@pivot/extension-api";

// What the core tells its host about a run, for the operator's log. Facts only: ids, thread keys and counts, never message
// text, settings or credentials. The host decides how to print them (PivotCoreOptions.onEvent).
export type PivotEvent =
  /** A Trigger reached `receive`. `duplicate`: this Source instance delivered it before; nothing was recorded again. */
  | { readonly kind: "trigger-received"; readonly source: SourceInstance; readonly triggerId: string; readonly addressed: boolean; readonly duplicate: boolean }
  /**
   * What became of a Trigger. `filtered`: dropped before the Main Session. `main-session`: relayed to it, `ticketIds` are the
   * candidate Tickets. `ticket`: fan-out handed it straight to the one live Ticket its Thread subscribes, no Main Session
   * turn; `ticketIds` is that Ticket, and a `delivered` event follows once the hand-over itself lands. `started`: the Main
   * Session created Tickets from it. `delivered` / `resumed`: it was handed to a Ticket (`resumed`: the Ticket had ended
   * and is open again). `handback` (fan-out F2): that Ticket returned it with a reason; `ticketIds` is that Ticket, and
   * it is a Main Session candidate again.
   */
  | {
      readonly kind: "disposition";
      readonly source: SourceInstance;
      readonly triggerId: string;
      readonly outcome: "filtered" | "main-session" | "ticket" | "started" | "delivered" | "resumed" | "handback";
      readonly ticketIds: readonly string[];
    }
  /** A Ticket was created, in the Thread the messenger opened for it (or the Trigger's own). */
  | { readonly kind: "ticket-opened"; readonly ticketId: string; readonly startThread: ThreadKey }
  /** One send attempt of an outgoing message ended. `failed`: transient, the Receipt stays pending. `gone`: the Thread is gone. */
  | { readonly kind: "receipt"; readonly messageId: string; readonly threadKey: ThreadKey; readonly result: "sent" | "gone" | "failed"; readonly attempts: number }
  /** A Ticket reached an end: its period ended, a person stopped it, or its Executor reported (or Recovery found) a failure. */
  | { readonly kind: "ticket-finished"; readonly ticketId: string; readonly outcome: "completed" | "dropped" | "stopped" | "failed" };
