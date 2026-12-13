// The page's own code: a rebuild on the host (a deploy, or the dev supervisor's hot reload) replaces `app.js`, but a
// page already open keeps running the bundle it loaded - a reload, or a new visit, is the only way it learns. After
// #378's renderer landed, a console left open drew answers only when they committed and looked like a streaming bug.
//
// The baseline is the bundle the document is running (`baselineBuild`), never the first read of what the host serves now:
// a rebuild between the load and that read would otherwise pass for the page's own code. The host names that bundle in the
// page it serves (`/app.js?v=<digest>`), and a module of the bundle reads it from its own URL - no request, so no cache
// answer can change it. Every later read of the served bundle is compared with it; a changed id must hold for two reads,
// since a build being written is readable while its file is partial. Confirmed builds wait for this tab to be safe.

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
  const tag = await ctx.client.buildTag();
  // The host is down, restarting, or serving no page: keep what we have and ask again at the next read.
  if (tag === undefined) return;
  // An update prepared but not yet activated built the page for a host that is still running the old code: reloading now
  // would put the new console in front of the old host, so the reload waits for the restart the chip offers.
  if (ctx.state.update?.prepare?.phase === "prepared" || ctx.state.update?.restartNeeded === true) return;
  const { build } = ctx;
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
  ctx.reload();
}
