// The page's own code: a rebuild on the host (a deploy, or the dev supervisor's hot reload) replaces `app.js`, but a
// page already open keeps running the bundle it loaded - a reload, or a new visit, is the only way it learns. After
// #378's renderer landed, a console left open drew answers only when they committed and looked like a streaming bug.
// Read the served bundle's ETag on the Health cadence and reload when it changed. The new id must hold for two reads,
// since a build being written is readable while its file is partial. A send in flight holds the reload to the next
// read; drafts live in storage and the URL names the view, so the reload gives back the same page on new code.

import type { Context } from "./context.ts";

export async function refreshBuild(ctx: Context): Promise<void> {
  if (ctx.state.sending.size > 0) return;
  const tag = await ctx.client.buildTag();
  // The host is down, restarting, or serving no page: keep the id this page booted with and ask again at the next read.
  if (tag === undefined) return;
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
  if (build.pending === tag) {
    ctx.reload();
    return;
  }
  build.pending = tag;
}
