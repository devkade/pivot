// Keep the Executor's automatic resume and a person's manual retry in agreement about when to compact.
import { isContextOverflow, isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai";

/** Classify Durable's stored error text. Size refusals, including the relay spelling Pi misses (#341), take precedence. */
export function modelFailure(detail: string | undefined): "overflow" | "transient" | "other" {
  if (!detail) return "other";
  const message = { stopReason: "error", errorMessage: detail } as AssistantMessage;
  if (isContextOverflow(message) || /exceeds the model'?s context window/i.test(detail)) return "overflow";
  return isRetryableAssistantError(message) ? "transient" : "other";
}
