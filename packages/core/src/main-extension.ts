// Main's Durable extension: the core's Main tools and tasks, and the hooks that act on Main's runs. It keeps the extension
// name an earlier build stored, so a root created then still selects it (S8 contract, 3.6).
import { GenerationTask, hook, defineExtension, type Extension } from "@earendil-works/pi-durable";
import { createCompactionHook } from "./compaction.ts";
import { settleDecisionReplies } from "./main-questions.ts";
import { createInboxReplyHook } from "./inbox.ts";
import { createInstructionsNoticeHook } from "./instructions-notice.ts";
import { createLoopStopHook, createLoopStopTask } from "./loop-stop.ts";
import { createMainCacheHook } from "./main-cache.ts";
import type { PivotCoreOptions } from "./options.ts";
import { createReplyNudgeHook } from "./reply-nudge.ts";
import type { Runtime } from "./runtime-context.ts";

/** Always install settlement for replay. Options gate new loop detection and reminders for undelivered text. */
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
      hook(GenerationTask, {
        async beforeRequest(_request, api) {
          const rt = runtimeOf();
          if (api.conversationId === rt.root.id) await settleDecisionReplies(rt);
          return undefined;
        },
      }),
      createInboxReplyHook(runtimeOf),
      createInstructionsNoticeHook(),
      // Detection follows the count; settling a run the loop stop touched does not, so a restart that changed the count
      // still asks a run the old one ended for its owed replies.
      ...(loopRounds > 0 ? [createLoopStopHook(loopStop, loopRounds)] : []),
      createReplyNudgeHook(runtimeOf, options.replyNudge === true),
    ],
  });
}
