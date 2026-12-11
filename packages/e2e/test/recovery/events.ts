import { appendFileSync, readFileSync } from "node:fs";

// One line of <dir>/events.jsonl. The child appends synchronously, so a line written before a SIGKILL is never lost.
export type ChildEvent = { readonly pid: number; readonly tag: string } & (
  | { readonly t: "process-start"; readonly phase: string; readonly killAt: string | null }
  | { readonly t: "ready" }
  | { readonly t: "failpoint"; readonly name: string; readonly hit: number }
  | { readonly t: "extension.start"; readonly ticketId: string }
  | {
      readonly t: "main.call";
      readonly n: number;
      // Trigger and Report refs found in the whole conversation the model was shown (a duplicate relay shows up as a repeat).
      readonly triggers: readonly string[];
      readonly reports: readonly string[];
      readonly toolResult: string | null;
    }
  | { readonly t: "exec.call"; readonly n: number; readonly users: number; readonly results: number }
  | { readonly t: "quiescent" }
  | { readonly t: "kill"; readonly at: string }
);

export type EventInput = ChildEvent extends infer E ? (E extends ChildEvent ? Omit<E, "pid" | "tag"> : never) : never;

const eventsPath = (dir: string): string => `${dir}/events.jsonl`;
export const callsPath = (dir: string): string => `${dir}/discord-calls.jsonl`;
export const discordPath = (dir: string): string => `${dir}/discord.json`;
export const resultPath = (dir: string): string => `${dir}/result.json`;

export function appendEvent(dir: string, tag: string, event: EventInput): void {
  appendFileSync(eventsPath(dir), `${JSON.stringify({ pid: process.pid, tag, ...event })}\n`);
}

export function readEvents(dir: string): ChildEvent[] {
  let text: string;
  try {
    text = readFileSync(eventsPath(dir), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as ChildEvent);
}

export interface TicketResult {
  readonly ticketId: string;
  // Relay headers and Main's acknowledgements name this alias; storage and dispositions use ticketId.
  readonly displayId: string;
  readonly startThread: string;
  readonly stage: string;
  readonly assignments: number;
  readonly outcome: { readonly text: string; readonly evidence: string | null } | null;
  readonly ack: string | null;
  // The seal probe (I4): a late submit to the Executor conversation. null when the child did not probe.
  readonly seal: { readonly status: string; readonly reported: boolean; readonly execCallsUnchanged: boolean } | null;
}

export interface ChildResult {
  readonly tickets: readonly TicketResult[];
  readonly openTickets: readonly string[];
  readonly pendingReceipts: readonly string[];
  readonly dispositionKindByTriggerId: Readonly<Record<string, string>>;
}
