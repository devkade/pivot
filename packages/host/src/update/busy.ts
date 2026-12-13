// Work that a supervised update must let finish before restarting the host.
import type { ConsoleCore } from "@pivot/core";

/** Reports working Tickets and Main compaction. Main's in-flight answer has no durable read. */
export async function busy(core: ConsoleCore | undefined): Promise<string | undefined> {
  if (core === undefined) throw new Error("Pivot이 열리지 않았습니다");
  const [working, compaction] = await Promise.all([
    core.read({ kind: "tickets", where: { status: ["working"] }, limit: 1 }),
    core.read({ kind: "compaction", conversation: "main" }),
  ]);
  const compacting = (compaction?.running.length ?? 0) > 0;
  if (working.items.length === 0) return compacting ? "Main 압축" : undefined;
  return compacting ? "작업 중인 Ticket 있음, Main 압축" : "작업 중인 Ticket 있음";
}
