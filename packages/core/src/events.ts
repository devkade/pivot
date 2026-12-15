import type { SourceInstance, ThreadKey } from "@pivot/extension-api";

// What the core tells its host about a run, for the person's log. Facts only: ids, thread keys and counts, never message
// text, settings or credentials. The host decides how to print them (PivotCoreOptions.onEvent).
export type PivotEvent =
  /** A Trigger reached `receive`. `duplicate`: this Source instance delivered it before; nothing was recorded again. */
  | { readonly kind: "trigger-received"; readonly source: SourceInstance; readonly triggerId: string; readonly addressed: boolean; readonly duplicate: boolean }
  /**
   * What became of a Trigger. `filtered`: dropped before the Main Session. `main-session`: relayed to it, `ticketIds` are
   * the candidate Tickets. `started`: the Main Session created Tickets from it. `delivered` / `resumed`: it was handed
   * to a Ticket (`resumed`: the Ticket had ended and is open again). `cleared`: it was a person's `/clear`, so the Main
   * Session's context started over instead of reading it.
   */
  | {
      readonly kind: "disposition";
      readonly source: SourceInstance;
      readonly triggerId: string;
      readonly outcome: "filtered" | "main-session" | "ticket" | "started" | "delivered" | "resumed" | "cleared";
      readonly ticketIds: readonly string[];
    }
  /** A Ticket was created, in the Thread the messenger opened for it (or the Trigger's own). */
  | { readonly kind: "ticket-opened"; readonly ticketId: string; readonly number: number; readonly startThread: ThreadKey }
  /**
   * The Start Thread remained silent past the opening deadline. The core attempted its held fallback; the Receipt
   * event separately records whether that send reached the Channel.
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
  /**
   * A Main run sent the same tool calls `rounds` rounds in a row and the loop stop asked for a steer (loop-stop.ts). A
   * best-effort notice, emitted once the steer is committed and before the round places it; not proof the model read it.
   */
  | { readonly kind: "main-loop-steered"; readonly tools: readonly string[]; readonly rounds: number }
  /** It kept repeating them after that steer and the loop stop asked to end the run; best-effort, as above. */
  | { readonly kind: "main-loop-stopped"; readonly tools: readonly string[]; readonly rounds: number }
  /**
   * An Executor run sent the same tool calls `rounds` rounds in a row and the loop stop asked for a steer (loop-stop.ts).
   * The built-in Executor runs with no default turn limit (#700), so this is its runaway guard; best-effort, as above.
   */
  | { readonly kind: "executor-loop-steered"; readonly tools: readonly string[]; readonly rounds: number }
  /** It kept repeating them after that steer and the loop stop ended the run; the self-check asks it to report next. */
  | { readonly kind: "executor-loop-stopped"; readonly tools: readonly string[]; readonly rounds: number }
  /**
   * A Main run that was asked to answer in these threads ended without calling `reply`, in text or because the loop stop
   * ended it; Main was asked once more.
   */
  | { readonly kind: "reply-nudged"; readonly threadKeys: readonly string[] }
  /** The run that nudge started also ended without `reply`: the person in these threads got no answer. */
  | { readonly kind: "answer-not-sent"; readonly threadKeys: readonly string[] }
  /**
   * Durable started compacting a conversation, whatever asked for it: `manual` (a person, through `Core.compact`),
   * `threshold` (the context passed the compaction threshold) or `overflow` (the provider refused the context).
   * `entries`: how many entries the summary replaces. Best-effort: a compaction a recovery reruns is reported again.
   */
  | {
      readonly kind: "compaction-started";
      readonly conversation: "main" | "executor";
      readonly conversationId: number;
      readonly reason: "manual" | "threshold" | "overflow";
      readonly entries: number;
    }
  /**
   * The provider limit gate (#543) met a rate limit or overload for `provider` and began one shared backoff episode:
   * `nextTryAt` is when the gate will send its next request, `reason` what the provider refused with. Emitted once per
   * episode, not once per failed request.
   */
  | { readonly kind: "provider-limited"; readonly provider: string; readonly reason: "rate-limited" | "overloaded"; readonly nextTryAt: number }
  /**
   * The provider limit gate met a non-retried authentication or permission refusal (for example HTTP 403
   * permission_error) and announced it: the person must fix the provider login or access. Emitted once per episode.
   */
  | { readonly kind: "provider-failed"; readonly provider: string; readonly reason: "organization" | "authentication" | "permission" }
  /** The provider answered again and the episode's waiting work continues. Emitted once per episode. */
  | { readonly kind: "provider-recovered"; readonly provider: string }
  /**
   * A compaction a person asked for (`Core.compact`): `requested` once it is recorded, then how it ended. `conversation`
   * is "main" or the Ticket's id; token counts are estimates of the model context.
   */
  | {
      readonly kind: "compaction";
      readonly conversation: string;
      readonly requestId: string;
      readonly state: "requested" | "compacted" | "nothing" | "failed" | "aborted";
      readonly tokensBefore: number;
      readonly tokensAfter?: number;
    };
