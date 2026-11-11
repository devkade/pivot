import type { PivotEvent } from "@pivot/core";

const sourceOf = (source: { readonly extension: string; readonly instance: string }): string => `${source.extension}:${source.instance}`;
const idsOf = (ids: readonly string[]): string => (ids.length === 0 ? "none" : ids.join(","));

// One `pivot:` line per lifecycle event. Ids, thread keys and counts only: no message text, settings or credentials.
export function lifecycleLine(event: PivotEvent): string {
  switch (event.kind) {
    case "trigger-received":
      return `pivot: trigger received source=${sourceOf(event.source)} trigger=${event.triggerId} addressed=${event.addressed ? "yes" : "no"}${event.duplicate ? " duplicate" : ""}`;
    case "disposition": {
      const head = `pivot: disposition source=${sourceOf(event.source)} trigger=${event.triggerId}`;
      if (event.outcome === "filtered") return `${head} filtered`;
      if (event.outcome === "main-session") return `${head} main-session candidates=${idsOf(event.ticketIds)}`;
      if (event.outcome === "started") return `${head} started tickets=${idsOf(event.ticketIds)}`;
      return `${head} ${event.outcome} tickets=${idsOf(event.ticketIds)}`;
    }
    case "ticket-opened":
      return `pivot: ticket opened ticket=${event.ticketId} thread=${event.startThread}`;
    case "receipt":
      return `pivot: receipt ${event.result} message=${event.messageId} thread=${event.threadKey} attempts=${event.attempts}`;
    case "ticket-finished":
      return `pivot: ticket finished ticket=${event.ticketId} outcome=${event.outcome}`;
  }
}
