import type { PivotEvent } from "@pivot/core";
import type { SpanAttributes, TelemetryMetrics } from "@earendil-works/pi-telemetry";

export const EVENTS_COUNTER = "pivot.events";

// The lifecycle events were log lines only: a person could grep them, nothing could count them over time (#272 asks how
// often Main loops, is nudged, or leaves an answer unsent). Each event now also adds one to `pivot.events`, labelled by
// its kind and a low-cardinality outcome. Ids, thread keys and counts stay in the log line; the counter carries names.
function outcomeOf(event: PivotEvent): string {
  switch (event.kind) {
    case "trigger-received":
      return event.duplicate ? "duplicate" : event.addressed ? "addressed" : "unaddressed";
    case "disposition":
      return event.outcome;
    case "ticket-opened":
      return "opened";
    case "ticket-unanswered":
      return "unanswered";
    case "receipt":
      return event.final === true ? `${event.result}-final` : event.result;
    case "ticket-finished":
      return event.outcome;
    case "main-loop-steered":
      return "steered";
    case "main-loop-stopped":
      return "stopped";
    case "executor-loop-steered":
      return "steered";
    case "executor-loop-stopped":
      return "stopped";
    case "reply-nudged":
      return "nudged";
    case "answer-not-sent":
      return "not-sent";
    case "compaction":
      return event.state;
    case "compaction-started":
      return event.reason;
    case "provider-limited":
      return event.reason;
    case "provider-failed":
      return event.reason;
    case "provider-recovered":
      return "recovered";
  }
}

function attributesOf(event: PivotEvent): SpanAttributes {
  const base: SpanAttributes = { kind: event.kind, outcome: outcomeOf(event) };
  if (event.kind === "trigger-received" || event.kind === "disposition") return { ...base, source: event.source.entry };
  if (event.kind === "compaction-started") return { ...base, conversation: event.conversation };
  if (event.kind === "compaction") return { ...base, conversation: event.conversation === "main" ? "main" : "executor" };
  return base;
}

/** What `onEvent` calls beside the log line: one count per lifecycle event. */
export function eventCounter(metrics: TelemetryMetrics): (event: PivotEvent) => void {
  const counter = metrics.counter(EVENTS_COUNTER, { description: "Pivot lifecycle events by kind and outcome.", unit: "event" });
  return (event) => counter.add(1, attributesOf(event));
}
