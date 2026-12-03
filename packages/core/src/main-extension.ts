// Main's Durable extension: the core's Main tools and tasks, and the hooks that act on Main's runs. It keeps the extension
// name an earlier build stored, so a root created then still selects it (S8 contract, 3.6).
import { defineExtension, type Extension } from "@earendil-works/pi-durable";
import { createCompactionHook } from "./compaction.ts";
import { createInstructionsNoticeHook } from "./instructions-notice.ts";
import { createLoopSettleHook, createLoopStopHook, createLoopStopTask } from "./loop-stop.ts";
import { createMainCacheHook } from "./main-cache.ts";
import type { PivotCoreOptions } from "./options.ts";
import { createReplyNudgeHook } from "./reply-nudge.ts";
import type { Runtime } from "./runtime-context.ts";

/** `base` with the loop stop's task, its settle hook and Main's hooks; the reply nudge and loop detection only when `options` turn them on. */
export function mainExtensionOf(base: Extension, runtimeOf: () => Runtime, options: Pick<PivotCoreOptions, "replyNudge" | "mainLoopRounds">): Extension {
  const loopStop = createLoopStopTask(runtimeOf);
  const loopRounds = options.mainLoopRounds ?? 0;
  return defineExtension({
    ...base,
    // Installed with the loop stop off too: a task created before a restart that turned it off still runs to its end.
    tasks: [...(base.tasks ?? []), loopStop],
    hooks: [
      ...(base.hooks ?? []),
      createCompactionHook(runtimeOf),
      createMainCacheHook(runtimeOf),
      createInstructionsNoticeHook(),
      ...(options.replyNudge === true ? [createReplyNudgeHook(runtimeOf)] : []),
      // Detection follows the count; settling a run the loop stop touched does not, so a restart that changed the count
      // still asks a run the old one ended for its owed replies.
      ...(loopRounds > 0 ? [createLoopStopHook(loopStop, loopRounds)] : []),
      createLoopSettleHook(runtimeOf),
    ],
  });
}
