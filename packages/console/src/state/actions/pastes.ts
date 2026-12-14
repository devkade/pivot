// The long pastes a composer holds: added from the clipboard, taken back into the field, or dropped.

import { type Paste, tooLongToPaste } from "../pastes.ts";
import { viewKey } from "../store.ts";
import type { View } from "../types.ts";
import type { Context } from "./context.ts";
import { pasteKey } from "./saved.ts";

function makePaste(ctx: Context, text: string): Paste {
  return { id: ctx.randomId(), text, chars: Array.from(text).length };
}

function restorePastes(ctx: Context, view: View, storage: Context["storage"]): void {
  ctx.state.pasteStorage = storage;
  const key = viewKey(view);
  if (ctx.state.pastes.has(key)) return;
  const raw = storage.getItem(pasteKey(key));
  if (raw === null) return;
  let texts: unknown;
  try {
    texts = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(texts) || !texts.every((text) => typeof text === "string")) return;
  ctx.state.pastes.set(key, texts.map((text) => makePaste(ctx, text)));
  ctx.store.emit("composer", key);
}

function updatePastes(ctx: Context, key: string, pastes: readonly Paste[]): void {
  const storage = ctx.state.pasteStorage;
  const previous = ctx.state.pastes.get(key) ?? [];
  if (pastes.length === 0) ctx.state.pastes.delete(key);
  else ctx.state.pastes.set(key, pastes);
  try {
    if (pastes.length === 0) storage?.removeItem(pasteKey(key));
    else storage?.setItem(pasteKey(key), JSON.stringify(pastes.map((paste) => paste.text)));
    ctx.state.unsavedPastes.delete(key);
  } catch {
    // A failed append leaves earlier logs safe. Discard a snapshot only if it could revive a removed or sent log.
    if (previous.some((paste) => !pastes.includes(paste))) storage?.removeItem(pasteKey(key));
    ctx.state.unsavedPastes.add(key);
  }
  ctx.store.emit("composer", key);
}

/** Holds `text` as `view`'s next paste, unless it is short enough to sit in the field after all. */
function addPaste(ctx: Context, view: View, text: string): boolean {
  const key = viewKey(view);
  if (text === "" || !tooLongToPaste(text)) return false;
  const kept = ctx.state.pastes.get(key) ?? [];
  updatePastes(ctx, key, [...kept, makePaste(ctx, text)]);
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
  if (left.length !== kept.length) updatePastes(ctx, key, left);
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
  if (left.length !== kept.length) updatePastes(ctx, key, left);
}

/** The composer's long-paste gestures, bound to one page's state: hold a paste, take it back into the field, drop it. */
export function pasteActions(ctx: Context) {
  return {
    restorePastes: (view: View, storage: Context["storage"]) => restorePastes(ctx, view, storage),
    addPaste: (view: View, text: string) => addPaste(ctx, view, text),
    takePaste: (view: View, id: string) => takePaste(ctx, view, id),
    removePaste: (view: View, id: string) => removePaste(ctx, view, id),
  };
}
