// Compare the running module URL with two consecutive reads of the active page. The version
// covers CSS and lazy chunks too. A legacy host only names the app.js digest.

import type { Context } from "./context.ts";

/**
 * Record the bundle this page is running, before any other read can wait. Without an id (a page a host did not name),
 * the first served read is the baseline, as it was before.
 */
export async function baselineBuild(ctx: Context): Promise<void> {
  if (ctx.build.seen !== undefined) return;
  const id = ctx.runningBuild();
  if (id !== undefined && id !== "") ctx.build.seen = id;
}

/** Work that leaving this document could interrupt or erase, including work outside the active view. */
export function hasTransientWork({ state, recalling }: Context): boolean {
  return state.sending.size > 0 || recalling.size > 0 || state.readingImages > 0 || state.composing ||
    state.attachments.size > 0 || state.unsavedPastes.size > 0 || state.unsavedDrafts.size > 0;
}

export async function refreshBuild(ctx: Context): Promise<void> {
  if (ctx.state.sending.size > 0) return;
  const { build } = ctx;
  if (build.navigating) return;
  const tag = await ctx.client.buildTag(build.seen?.includes("."));
  if (build.navigating) return;
  // The host is down, restarting, or serving no page: keep what we have and ask again at the next read.
  if (tag === undefined) {
    build.pending = undefined;
    return;
  }
  // An update prepared but not yet activated built the page for a host that is still running the old code: reloading now
  // would put the new console in front of the old host, so the reload waits for the restart the chip offers.
  if (ctx.state.update?.prepare?.phase === "prepared" || ctx.state.update?.restartNeeded === true) {
    build.pending = undefined;
    return;
  }
  if (build.seen === undefined) {
    build.seen = tag;
    return;
  }
  if (tag === build.seen) {
    build.pending = undefined;
    return;
  }
  // A build being written can answer with a partial file; only an id that stays is a finished build.
  if (build.pending !== tag) {
    build.pending = tag;
    return;
  }
  // Check after the last await. A send or an image read may have started during the request.
  if (hasTransientWork(ctx) || ctx.state.pastes.size > 0 || ctx.state.page !== undefined) return;
  // Acknowledgement leaves cancel and edit on the pending row until placement or withdrawal.
  for (const conversation of ctx.state.conversations.values()) {
    if (conversation.pending?.length) return;
  }
  const version = tag.includes(".") ? tag.slice(0, 64) : undefined;
  build.navigating = ctx.reload(version) !== false;
}
