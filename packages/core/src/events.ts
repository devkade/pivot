import type { SourceInstance, ThreadKey } from "@pivot/extension-api";

// What the core tells its host about a run, for the person's log. Facts only: ids, thread keys and counts, never message
// text, settings or credentials. The host decides how to print them (PivotCoreOptions.onEvent).
export type PivotEvent =
  /** A Trigger reached `receive`. `duplicate`: this Source instance delivered it before; nothing was recorded again. */
  | { readonly kind: "trigger-received"; readonly source: SourceInstance; readonly triggerId: string; readonly addressed: boolean; readonly duplicate: boolean }
  /**
   * What became of a Trigger. `filtered`: dropped before the Main Session. `main-session`: relayed to it, `ticketIds` are
   * the candidate Tickets. `started`: the Main Session created Tickets from it. `delivered` / `resumed`: it was handed
   * to a Ticket (`resumed`: the Ticket had ended and is open again).
   */
  | {
      readonly kind: "disposition";
      readonly source: SourceInstance;
      readonly triggerId: string;
      readonly outcome: "filtered" | "main-session" | "ticket" | "started" | "delivered" | "resumed";
      readonly ticketIds: readonly string[];
    }
  /** A Ticket was created, in the Thread the messenger opened for it (or the Trigger's own). */
  | { readonly kind: "ticket-opened"; readonly ticketId: string; readonly startThread: ThreadKey }
  /**
   * A Ticket's Thread was still silent `OPEN_NOTICE_DELAY_MS` after the Ticket opened, so the core wrote its held opening
   * line (outbox.ts `sweepOpenings`). The Main run that opened the Ticket never told the person: the answer that should
   * have been a `reply` is missing, which is a fault of that run, not the normal way a Ticket opens.
   */
  | { readonly kind: "ticket-unanswered"; readonly ticketId: string; readonly threadKey: ThreadKey }
  /**
   * One send attempt of an outgoing message ended. `failed`: transient, the Receipt stays pending. `gone`: the Thread is
   * gone. `failed` with `final`: every attempt was used, so the Receipt is `failed` and nothing more of it will be sent.
   * `error` is the Channel's own last words about a failed send.
   */
  | {
      readonly kind: "receipt";
      readonly messageId: string;
      readonly threadKey: ThreadKey;
      readonly result: "sent" | "gone" | "failed";
      readonly attempts: number;
      readonly error?: string;
      readonly final?: boolean;
    }
  /** A Ticket reached an end: its period ended, a person stopped it, or its Executor reported (or Recovery found) a failure. */
  | { readonly kind: "ticket-finished"; readonly ticketId: string; readonly outcome: "completed" | "dropped" | "stopped" | "failed" }
  /** A Main run that was asked to answer in these threads ended in text without calling `reply`; Main was asked once more. */
  | { readonly kind: "reply-nudged"; readonly threadKeys: readonly string[] }
  /** The run that nudge started also ended without `reply`: the person in these threads got no answer. */
  | { readonly kind: "answer-not-sent"; readonly threadKeys: readonly string[] };
