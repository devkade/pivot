// S8 additions to the child's records (scenario `compact`). The S2 to S7 logs stay as they are; what S8 needs goes to a
// separate append-only log (compaction-events.jsonl, written synchronously, so a line before a SIGKILL is never lost) and to
// a `compaction` field of result.json.
import { appendFileSync, readFileSync } from "node:fs";

export type CompactionEvent = { readonly pid: number; readonly tag: string } & (
  // The padding filler's turn ended (probe.mainIdle): the next generation crosses the threshold.
  | { readonly t: "compaction-pending"; readonly compactions: number }
  // The filler turn that compacts was answered and Main is idle; `compactions` is probe.mainCompactions().
  | { readonly t: "compacted"; readonly compactions: number }
  // The Health board's `core/main-compaction` entry, read right after the host opened and at quiescence.
  | { readonly t: "health"; readonly at: "open" | "quiescent"; readonly status: string; readonly detail: string | null }
);

export type CompactionEventInput = CompactionEvent extends infer E ? (E extends CompactionEvent ? Omit<E, "pid" | "tag"> : never) : never;

export const compactionEventsPath = (dir: string): string => `${dir}/compaction-events.jsonl`;

export function appendCompactionEvent(dir: string, tag: string, event: CompactionEventInput): void {
  appendFileSync(compactionEventsPath(dir), `${JSON.stringify({ pid: process.pid, tag, ...event })}\n`);
}

export function readCompactionEvents(dir: string): CompactionEvent[] {
  let text: string;
  try {
    text = readFileSync(compactionEventsPath(dir), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as CompactionEvent);
}

// What the child reads at quiescence, next to S2's ChildResult (same file, extra field).
export interface CompactionResult {
  readonly compactions: number;
  readonly health: { readonly status: string; readonly detail: string | null };
  // Ticket id by the file its ask names.
  readonly ticketByFile: Readonly<Record<string, string>>;
  readonly stages: Readonly<Record<string, string>>;
  readonly statuses: Readonly<Record<string, string>>;
}
