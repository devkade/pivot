// One reading of "the provider refused this request for its size", so the self-check (which decides whether a failed run
// may be resumed) and a retry (which decides whether the conversation must be compacted first) cannot disagree.
//
// pi-ai's own classifier is the first word. Some relays word it in a way pi-ai 1.7.0's patterns do not cover: the one
// #341 served was "The request exceeds the model's context window." — pi-ai reads it as an ordinary model error.
import { isContextOverflow, type AssistantMessage } from "@earendil-works/pi-ai";

const OVERFLOW_TEXT = /exceeds the model'?s context window/i;

/** Whether `detail`, a provider's `model_error` text, says the request was too large for the model's context window. */
export function isOverflow(detail: string | undefined): boolean {
  if (detail === undefined) return false;
  if (OVERFLOW_TEXT.test(detail)) return true;
  return isContextOverflow({ stopReason: "error", errorMessage: detail } as AssistantMessage);
}
