// What the page says about itself: the one status line, and the follows' link to Pivot.

import { connectionWords } from "../status.ts";
import type { Context } from "./context.ts";

/**
 * Says on the page's one status line (#160) what an action just did, or what came on its own: a finished answer, a
 * change of the connection's state. Focus stays where it is.
 */
export function announce({ state, store }: Context, text: string): void {
  state.status = text;
  store.emit("status");
}

const connectionNow = ({ state, now }: Context) =>
  connectionWords({ connected: state.connected, failures: state.connFailures, lastEventAt: state.lastEventAt, detail: state.connDetail }, now());

// A follow opened, or an attempt to open one failed: the failures count up until one opens again. A change of state
// (live, reconnecting, cannot reach) is said once on the status line, the page's one live region (#160); another
// failed attempt in the same state is not.
export function setConnected(ctx: Context, connected: boolean, detail?: string): void {
  const { state, store } = ctx;
  const before = connectionNow(ctx).state;
  state.connected = connected;
  state.connFailures = connected ? 0 : state.connFailures + 1;
  state.connDetail = connected ? undefined : (detail ?? state.connDetail);
  if (connected) state.lastEventAt = ctx.now();
  store.emit("connection");
  const after = connectionNow(ctx);
  if (after.state !== before) announce(ctx, after.label);
}
