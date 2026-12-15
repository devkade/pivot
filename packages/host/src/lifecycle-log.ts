import type { PivotEvent } from "@pivot/core";

const sourceOf = (source: { readonly entry: string }): string => source.entry;
const idsOf = (ids: readonly string[]): string => (ids.length === 0 ? "none" : ids.join(","));
const ERROR_MAX = 120;
// A Channel's error reaches this line as one word-safe field: no newlines, nothing unbounded, and no message text.
const errorOf = (error: string): string => error.replace(/\s+/g, " ").trim().slice(0, ERROR_MAX);

// One `pivot:` line per lifecycle event. Ids, thread keys and counts only: no message text, settings or credentials.
export function lifecycleLine(event: PivotEvent): string {
  switch (event.kind) {
    case "trigger-received":
      return `pivot: trigger received source=${sourceOf(event.source)} trigger=${event.triggerId} addressed=${event.addressed ? "yes" : "no"}${event.duplicate ? " duplicate" : ""}`;
    case "disposition": {
      const head = `pivot: disposition source=${sourceOf(event.source)} trigger=${event.triggerId}`;
      if (event.outcome === "filtered") return `${head} filtered`;
      if (event.outcome === "main-session") return `${head} main-session candidates=${idsOf(event.ticketIds)}`;
      if (event.outcome === "cleared") return `${head} cleared`;
      if (event.outcome === "started") return `${head} started tickets=${idsOf(event.ticketIds)}`;
      return `${head} ${event.outcome} tickets=${idsOf(event.ticketIds)}`;
    }
    case "ticket-opened":
      return `pivot: ticket opened ticket=${event.ticketId} thread=${event.startThread}`;
    case "ticket-unanswered":
      return `pivot: ticket unanswered ticket=${event.ticketId} thread=${event.threadKey}`;
    case "receipt":
      return `pivot: receipt ${event.result} message=${event.messageId} thread=${event.threadKey} attempts=${event.attempts}${event.error !== undefined ? ` error=${errorOf(event.error)}` : ""}${event.final === true ? " final" : ""}`;
    case "ticket-finished":
      return `pivot: ticket finished ticket=${event.ticketId} outcome=${event.outcome}`;
    case "main-loop-steered":
      return `pivot: main loop steered tools=${idsOf(event.tools)} rounds=${event.rounds}`;
    case "main-loop-stopped":
      return `pivot: main loop stopped tools=${idsOf(event.tools)} rounds=${event.rounds}`;
    case "executor-loop-steered":
      return `pivot: executor loop steered tools=${idsOf(event.tools)} rounds=${event.rounds}`;
    case "executor-loop-stopped":
      return `pivot: executor loop stopped tools=${idsOf(event.tools)} rounds=${event.rounds}`;
    case "reply-nudged":
      return `pivot: reply nudged threads=${idsOf(event.threadKeys)}`;
    case "answer-not-sent":
      return `pivot: answer not sent threads=${idsOf(event.threadKeys)}`;
    case "compaction-started":
      return `pivot: compaction started conversation=${event.conversation}:${event.conversationId} reason=${event.reason} entries=${event.entries}`;
    case "compaction":
      return `pivot: compaction ${event.state} conversation=${event.conversation} request=${event.requestId} tokens=${event.tokensBefore}${event.tokensAfter === undefined ? "" : `->${event.tokensAfter}`}`;
    case "provider-limited":
      return `pivot: provider limited provider=${event.provider} reason=${event.reason} next=${new Date(event.nextTryAt).toISOString()}`;
    case "provider-failed":
      return `pivot: provider failed provider=${event.provider} reason=${event.reason}`;
    case "provider-recovered":
      return `pivot: provider recovered provider=${event.provider}`;
  }
}
