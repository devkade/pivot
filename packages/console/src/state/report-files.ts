// File bytes are reusable only after the Host authorizes this access and confirms the retained revision.
import type { TicketFile } from "./types.ts";

/** Older Hosts always return the complete file. */
export type ReadReportFile = (ticketId: string, path: string, signal: AbortSignal, revision?: string) => Promise<TicketFile | { unchanged: true; revision: string }>;

/** Recheck the retained copy after the round trip because another file may have evicted it. */
export async function validateReportFile(read: ReadReportFile, ticketId: string, path: string, signal: AbortSignal, retained: () => TicketFile | undefined): Promise<TicketFile> {
  const revision = retained()?.revision;
  let result = await read(ticketId, path, signal, revision);
  if ("unchanged" in result) {
    if (!revision || result.revision !== revision) throw new Error("Unexpected file revision");
    const copy = retained();
    if (copy?.revision === revision) return copy;
    signal.throwIfAborted();
    result = await read(ticketId, path, signal);
  }
  if ("unchanged" in result || result.path !== path) throw new Error("Unexpected file response");
  return result;
}
