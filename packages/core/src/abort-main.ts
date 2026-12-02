// Stop Main without stopping its background Tickets and jobs.
import { InboxDoc } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import type { Runtime } from "./runtime-context.ts";

/**
 * Aborts Main's foreground work, then starts a run on any retained inputs.
 * Durable's default conversation abort does not cross background task boundaries.
 * The retained queue needs a `continue` if nothing else has started a run on it.
 * Stop withdraws inputs still queued from before the upgrade without `onAbort: "keep"`, and redelivering such a Trigger is a duplicate.
 */
export async function abortMain(rt: Runtime): Promise<void> {
  await rt.root.abort(CTX);
  const inbox = await rt.harness.snapshot(InboxDoc, rt.root.id, CTX);
  if ((inbox?.items.length ?? 0) > 0) await rt.root.submit({ type: "continue" }, CTX);
}
