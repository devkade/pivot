// What a person puts beside a message: the pictures a paste read, and taking one back out. The labels live in the message's
// own text (an Executor reads them there); these are the bytes that travel with it.

import { type Attachment, dropLabel, imageLabel, IMAGES_MAX, MESSAGE_MAX_BASE64, nextLabel, type ReadImage } from "../attachments.ts";
import { draftKey } from "./saved.ts";
import { viewKey } from "../store.ts";
import type { View } from "../types.ts";
import type { Context } from "./context.ts";

/** The bytes these base64 strings occupy in the outgoing JSON. */
export function encodedSize(images: readonly ReadImage[]): number {
  return images.reduce((total, image) => total + image.data.length, 0);
}

/**
 * Adds `images` to `view`'s message, up to the host's limit for one message, and answers the labels it took — none once the
 * message is full, so a composer that cannot hold another picture says so instead of dropping it in silence.
 */
function addAttachments(ctx: Context, view: View, images: readonly ReadImage[]): readonly number[] {
  const { state, store } = ctx;
  const key = viewKey(view);
  const kept = state.attachments.get(key) ?? [];
  const reserved = ctx.recalling.get(key);
  const room = IMAGES_MAX - kept.length - (reserved?.count ?? 0);
  if (room <= 0) return [];
  const added: Attachment[] = [];
  let label = nextLabel(kept, ctx.storage.getItem(draftKey(view)) ?? "");
  let remaining = MESSAGE_MAX_BASE64 - encodedSize(kept) - (reserved?.bytes ?? 0);
  for (const image of images) {
    if (added.length === room) break;
    if (image.data.length > remaining) continue;
    remaining -= image.data.length;
    // The id is the picture's own, not its label's: taking one out moves the numbers of the ones after it.
    added.push({ id: ctx.randomId(), label, name: image.name, mimeType: image.mimeType, data: image.data });
    label += 1;
  }
  if (added.length === 0) return [];
  state.attachments.set(key, [...kept, ...added]);
  store.emit("composer", key);
  return added.map((item) => item.label);
}

/**
 * Takes one picture out of `view`'s message. The pictures after it come down one label each: a label names the picture that
 * travels in that position, so the words and the bytes stay in the same order.
 */
function removeAttachment(ctx: Context, view: View, id: string): void {
  const { state, store } = ctx;
  const key = viewKey(view);
  const kept = state.attachments.get(key);
  if (kept === undefined) return;
  const removed = kept.find((item) => item.id === id);
  if (removed === undefined) return;
  const left = kept.filter((item) => item !== removed).map((item) => (item.label > removed.label ? { ...item, label: item.label - 1 } : item));
  if (left.length === 0) state.attachments.delete(key);
  else state.attachments.set(key, left);
  store.emit("composer", key);
}

/** The pictures the message in `key` carries now; empty once they have gone with a sent message. */
export function attachmentsOf(state: { readonly attachments: Map<string, readonly Attachment[]> }, key: string): readonly Attachment[] {
  return state.attachments.get(key) ?? [];
}

/**
 * The pictures that went with the message: those, and only those, leave the composer. A picture pasted while the request was
 * out is still the person's, and still named by the text they are writing.
 */
export function clearAttachments(ctx: Context, view: View, sent: readonly Attachment[], text: string): void {
  if (sent.length === 0) return;
  const key = viewKey(view);
  const kept = attachmentsOf(ctx.state, key);
  const ids = new Set(sent.map((item) => item.id));
  const left = kept.filter((item) => !ids.has(item.id)).map((item, i) => ({ ...item, label: i + 1 }));
  // Removing a tile changes the read-only field too. Compare the words without the labels each draft owns.
  const withoutPictures = (value: string, images: readonly Attachment[]) => images.reduceRight((draft, item) => dropLabel(draft, item.label), value);
  const draft = ctx.storage.getItem(draftKey(view)) ?? "";
  if (withoutPictures(draft, kept) === withoutPictures(text, sent)) {
    if (left.length === 0) ctx.storage.removeItem(draftKey(view));
    else ctx.storage.setItem(draftKey(view), left.map((item) => imageLabel(item.label)).join(" "));
  }
  if (left.length === 0) ctx.state.attachments.delete(key);
  else ctx.state.attachments.set(key, left);
  ctx.store.emit("composer", key);
}

/** The composer's picture gestures, bound to one page's state: paste a picture in, take one back out. */
export function attachmentActions(ctx: Context) {
  return {
    addAttachments: (view: View, images: readonly ReadImage[]) => addAttachments(ctx, view, images),
    removeAttachment: (view: View, id: string) => removeAttachment(ctx, view, id),
  };
}
