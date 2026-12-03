import { GenerationTask, hook } from "@earendil-works/pi-durable";
import type { HookRegistration } from "@earendil-works/pi-durable";
import type { Runtime } from "./runtime-context.ts";

/** Who a model request is for: Main, or an Executor and the Ticket it works on. Ids and names only. */
export type RequestLabels = { readonly "pivot.role": "main" | "executor"; readonly "pivot.conversation": number; readonly "pivot.ticket"?: string };

// Keyed by the telemetry span Durable hands both the `beforeRequest` hooks and the model call of the same request
// (`options.telemetry`), so the host's request telemetry (host model-telemetry.ts), which sees only the model call, can
// label it without a join. A WeakMap: the span's own lifetime bounds the entry.
const LABELS = new WeakMap<object, RequestLabels>();

/** The labels the core put on this request's telemetry parent; undefined for a request no core bundle prepared. */
export function requestLabelsOf(telemetry: unknown): RequestLabels | undefined {
  return typeof telemetry === "object" && telemetry !== null ? LABELS.get(telemetry) : undefined;
}

/** What the hook does for one request; exported so a host test can label a request without running a conversation. */
export function labelRequest(telemetry: object, labels: RequestLabels): void {
  LABELS.set(telemetry, labels);
}

// Registered in both core bundles. It changes nothing in the request; a failed lookup leaves the request unlabelled.
export function createRequestLabelHook(runtimeOf: () => Runtime): HookRegistration {
  return hook(GenerationTask, {
    async beforeRequest(_request, api, context) {
      try {
        const rt = runtimeOf();
        const main = api.conversationId === rt.root.id;
        const ticketId = main ? undefined : await rt.ticketOfConversation(api.conversationId);
        const labels: RequestLabels = {
          "pivot.role": main ? "main" : "executor",
          "pivot.conversation": api.conversationId as number,
          ...(ticketId === undefined ? {} : { "pivot.ticket": ticketId }),
        };
        labelRequest(context.telemetry, labels);
        // The phase span is the request span's parent, so a reader of older rows can join through it too.
        context.telemetry.setAttributes(labels);
      } catch {
        // Labels are a reader's convenience; the request goes out without them.
      }
      return undefined;
    },
  });
}
