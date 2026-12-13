// Work that a supervised update must let finish before restarting the host.
import type { ConsoleCore } from "@pivot/core";

/** Reports working Tickets and Main compaction. Main's in-flight answer has no durable read. */
export async function busy(core: ConsoleCore | undefined): Promise<string | undefined> {
  if (core === undefined) return undefined;
  const [working, compaction] = await Promise.all([
    core.read({ kind: "tickets", where: { status: ["working"] }, limit: 50 }),
    core.read({ kind: "compaction", conversation: "main" }),
  ]);
  const compacting = (compaction?.running.length ?? 0) > 0;
  const parts = [...(working.items.length === 0 ? [] : [`작업 중인 Ticket ${working.items.length}개`]), ...(compacting ? ["Main 압축"] : [])];
  return parts.length === 0 ? undefined : parts.join(", ");
}
