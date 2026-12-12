// The long pastes a composer holds: added from the clipboard, taken back into the field, or dropped.

import { type Paste, tooLongToPaste } from "../pastes.ts";
import { viewKey } from "../store.ts";
import type { View } from "../types.ts";
import type { Context } from "./context.ts";

/** Holds `text` as `view`'s next paste, unless it is short enough to sit in the field after all. */
function addPaste(ctx: Context, view: View, text: string): boolean {
  const key = viewKey(view);
  if (text === "" || !tooLongToPaste(text)) return false;
  const kept = ctx.state.pastes.get(key) ?? [];
  // The count is what the person sees: characters as they count them, not UTF-16 units, so an emoji is one.
  ctx.state.pastes.set(key, [...kept, { id: ctx.randomId(), text, chars: Array.from(text).length }]);
  ctx.store.emit("composer", key);
  return true;
}

/** The paste's own text, for a person who would rather see and edit it: it leaves the composer and goes back to the field. */
function takePaste(ctx: Context, view: View, id: string): string | undefined {
  const key = viewKey(view);
  const kept = ctx.state.pastes.get(key);
  if (kept === undefined) return undefined;
  const taken = kept.find((paste) => paste.id === id);
  if (taken === undefined) return undefined;
  removePaste(ctx, view, id);
  return taken.text;
}

function removePaste(ctx: Context, view: View, id: string): void {
  const key = viewKey(view);
  const kept = ctx.state.pastes.get(key);
  if (kept === undefined) return;
  const left = kept.filter((paste) => paste.id !== id);
  if (left.length === kept.length) return;
  if (left.length === 0) ctx.state.pastes.delete(key);
  else ctx.state.pastes.set(key, left);
  ctx.store.emit("composer", key);
}

/** The pastes `key`'s message carries now; empty once they have gone with a sent message. */
export function pastesOf(state: { readonly pastes: Map<string, readonly Paste[]> }, key: string): readonly Paste[] {
  return state.pastes.get(key) ?? [];
}

/** The pastes that went with the message leave the composer; one pasted while the request was out stays. */
export function clearPastes(ctx: Context, key: string, sent: readonly Paste[]): void {
  const kept = ctx.state.pastes.get(key);
  if (kept === undefined || sent.length === 0) return;
  const left = kept.filter((paste) => !sent.includes(paste));
  if (left.length === kept.length) return;
  if (left.length === 0) ctx.state.pastes.delete(key);
  else ctx.state.pastes.set(key, left);
  ctx.store.emit("composer", key);
}

/** The composer's long-paste gestures, bound to one page's state: hold a paste, take it back into the field, drop it. */
export function pasteActions(ctx: Context) {
  return {
    addPaste: (view: View, text: string) => addPaste(ctx, view, text),
    takePaste: (view: View, id: string) => takePaste(ctx, view, id),
    removePaste: (view: View, id: string) => removePaste(ctx, view, id),
  };
}
