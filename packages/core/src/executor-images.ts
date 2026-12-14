import { AgentDoc, type ConversationId } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import type { ExecutorImage, ExecutorInput, ImageRef } from "@pivot/extension-api";
import { attachmentOf } from "./attachment.ts";
import type { Runtime } from "./runtime-context.ts";
import type { TicketInput } from "./ticket-types.ts";

// Standalone Core and hosts with image intake disabled still have to fit an existing attachment on replay.
let fallback: ReturnType<typeof createNodePiImages> | undefined;
function fallbackImages() {
  fallback ??= createNodePiImages().catch((error) => {
    fallback = undefined;
    throw error;
  });
  return fallback;
}

/** Rebuild only at the Executor boundary: routing state never holds image bytes. Missing attachments do not lose text. */
export async function executorInput(rt: Runtime, ticket: TicketInput, text: string, refs: readonly ImageRef[] | undefined, lane?: ConversationId): Promise<ExecutorInput> {
  if (refs === undefined || refs.length === 0) return text;
  const executor = rt.executors.of(ticket);
  const models = typeof rt.options.models === "function" ? rt.options.models() : rt.options.models;
  const selected = (lane === undefined ? undefined : (await rt.harness.snapshot(AgentDoc, lane, CTX))?.model) ?? executor?.model;
  const model = selected === undefined ? undefined : models.getModel(selected.provider, selected.modelId);
  const limits = imageLimits(model);
  const images: ExecutorImage[] = [];
  const notes: string[] = [];
  for (const ref of refs) {
    const stored = await attachmentOf(rt, ref.ref);
    if (stored === undefined || stored.ref === "") {
      notes.push(`(image unavailable, ref ${ref.ref}: attachment document is missing; text only for this image)`);
      continue;
    }
    if (stored.width > limits.maxWidth || stored.height > limits.maxHeight || stored.base64Length > limits.maxBytes) {
      // Only an Executor with narrower limits needs another decode. The shared original remains unchanged.
      const processor = rt.options.executorImages ?? await fallbackImages();
      const fitted = await fitImage(Buffer.from(stored.data, "base64"), stored.mimeType, limits, processor);
      if (fitted.kind === "omitted") notes.push(`(image omitted, ref ${ref.ref}: ${fitted.note})`);
      else {
        images.push(fitted.image);
        notes.push(`(image re-fitted to Executor model limits, ref ${ref.ref}${fitted.notes.length === 0 ? "" : `: ${fitted.notes.join("; ")}`})`);
      }
    } else images.push({ type: "image", data: stored.data, mimeType: stored.mimeType });
  }
  const content = notes.length === 0 ? text : `${text}\n${notes.join("\n")}`;
  return images.length === 0 ? content : [{ type: "text", text: content }, ...images];
}
