// Keep the Executor's automatic resume and a person's manual retry in agreement about when to compact.
import { isContextOverflow, isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai";
import { GenerationTask, hook, type HookRegistration } from "@earendil-works/pi-durable";

const RELAY_OVERFLOW = /exceeds the model'?s context window/i;

/** Let Durable compact before it spends its retry budget on a transient error wrapping a size refusal. */
export function relayOverflowHook(): HookRegistration {
  return hook(GenerationTask, {
    afterResponse(message) {
      const detail = message.errorMessage;
      if (!detail || !RELAY_OVERFLOW.test(detail) || !isRetryableAssistantError(message) || isContextOverflow(message)) return;
      // Pi 1.10 classifies the message immediately after this hook. Keep the provider's text for diagnostics.
      message.errorMessage = `${detail} (input exceeds the context window)`;
    },
  });
}

/** Classify Durable's stored error text. Size refusals, including the relay spelling Pi misses (#341), take precedence. */
export function modelFailure(detail: string | undefined): "overflow" | "transient" | "other" {
  if (!detail) return "other";
  const message = { stopReason: "error", errorMessage: detail } as AssistantMessage;
  if (isContextOverflow(message) || RELAY_OVERFLOW.test(detail)) return "overflow";
  return isRetryableAssistantError(message) ? "transient" : "other";
}
