import { CompactionTask, hook } from "@earendil-works/pi-durable";
import type { HookRegistration } from "@earendil-works/pi-durable";
import type { Runtime } from "./runtime-context.ts";

// Durable compacts a conversation on its own when its context passes the threshold or overflows; only a compaction a
// person asked for (`Core.compact`) was reported to the host. This hook reports every one as it starts and decides
// nothing, so the hooks after it (Main's ticket-state summary) still choose the summary. Registered first in both core
// bundles. A recovery that reruns the compaction reports it again: the event is a notice, not a ledger.
export function createCompactionNoticeHook(runtimeOf: () => Runtime): HookRegistration {
  return hook(CompactionTask, {
    beforeCompact(compaction, api) {
      try {
        const rt = runtimeOf();
        rt.emit({
          kind: "compaction-started",
          conversation: api.conversationId === rt.root.id ? "main" : "executor",
          conversationId: api.conversationId as number,
          reason: compaction.reason,
          entries: compaction.entries.length,
        });
      } catch {
        // A notice never fails a compaction.
      }
      return undefined;
    },
  });
}
