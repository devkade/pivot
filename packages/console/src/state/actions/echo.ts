// The lines a slash command writes into its conversation's transcript, kept on this page only.

import { viewKey } from "../store.ts";
import type { Echo, View } from "../types.ts";
import type { Context } from "./context.ts";

// At most this many stay per conversation, so a long session cannot grow without end; the oldest ended ones go first.
const ECHO_MAX = 20;

const ended = (echo: Echo): boolean => echo.kind !== "compact" || echo.phase === "done";

export function addEcho(ctx: Context, view: View, echo: Echo): void {
  const key = viewKey(view);
  const echoes = [...(ctx.state.echoes.get(key) ?? []), echo];
  // One still running keeps its line and its Stop however many commands follow it.
  for (let index = echoes.findIndex(ended); echoes.length > ECHO_MAX && index !== -1; index = echoes.findIndex(ended)) echoes.splice(index, 1);
  ctx.state.echoes.set(key, echoes);
  ctx.store.emit("echo", key);
}

/** The echo `id` of `view`, if it is still kept. */
export function echoOf(ctx: Context, view: View, id: string): Echo | undefined {
  return ctx.state.echoes.get(viewKey(view))?.find((echo) => echo.id === id);
}

/** Replaces the echo of the same id; one already dropped stays dropped. */
export function putEcho(ctx: Context, view: View, echo: Echo): void {
  const key = viewKey(view);
  const echoes = ctx.state.echoes.get(key);
  if (!echoes?.some((each) => each.id === echo.id)) return;
  ctx.state.echoes.set(key, echoes.map((each) => (each.id === echo.id ? echo : each)));
  ctx.store.emit("echo", key);
}
