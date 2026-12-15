import type { RunOutcome, Trigger } from "@pivot/extension-api";
import type { ConsoleCore } from "./api.ts";

// Closed list of awaited points in the core. They are no-ops unless `PivotCoreOptions.testHooks.failpoint` is set; a test
// (or the SIGKILL harness) acts at the exact program point and never at a time.
export const FAILPOINTS = [
  "receive.before-commit",
  "receive.after-commit",
  "receive.after-handover-commit",
  "create.after-open-thread",
  "create.after-commit",
  "deliver.before-commit",
  "deliver.after-wait",
  "deliver.after-commit",
  "deliver.after-handoff",
  "ticket.before-start-commit",
  "ticket.after-start-commit",
  "ticket.after-session-admission",
  "ticket.after-brief-restore",
  "exec.after-submit",
  "report.before-commit",
  "report.after-commit",
  "report.after-attention-commit",
  "stop.before-commit",
  "stop.after-intent-commit",
  "stop.after-conversation-abort",
  "stop.after-task-abort",
  "retry.before-commit",
  "retry.after-commit",
  "settle.before-seal",
  "settle.after-seal",
  "reply.after-receipt-commit",
  "outbox.after-attempt-commit",
  "outbox.after-send",
  "outbox.after-status-commit",
  "recovery.before-assignments",
  "recovery.before-start",
  "recovery.after-assignments",
  "compaction.before-summary",
  "compaction.after-summary",
  "compact.after-record",
  "compact.after-admit",
  "job.after-kill-commit",
  "loop-stop.before-commit",
  "loop-stop.after-commit",
] as const;

export type FailpointName = (typeof FAILPOINTS)[number];

export interface PivotTestHooks {
  // Awaited at each named point; `hit` counts the hits of that name since this open, starting at 1. A hook that never
  // returns freezes that path (the SIGKILL harness kills the process there).
  failpoint?(name: FailpointName, hit: number): void | Promise<void>;
  // Called once per open, before Durable resumes. Gives a test the probe: foreign aborts, late submissions, seal checks.
  onOpen?(probe: PivotProbe): void;
}

export interface PivotProbe {
  // harness.abortTask on the Ticket task and nothing else: a foreign abort. The real stop is `Core.stop`.
  abortTicket(ticketId: string): Promise<void>;
  report: ConsoleCore["report"];
  // Aborts the Main Session's current turn (Conversation.abort); Ticket tasks are background boundaries and keep running.
  abortMain(): Promise<void>;
  // Submits to the Ticket's Executor conversation (key "probe:<n>").
  submitLate(ticketId: string, input: string): Promise<RunOutcome>;
  // The outbox index: messageIds of Receipts still pending.
  pendingReceipts(): Promise<readonly string[]>;
  // One periodic sweeper pass now (backoff applies), for tests that drive the clock.
  sweepOutbox(): Promise<void>;
  // The Ticket's Executor conversation has no model configured (sealed).
  sealed(ticketId: string): Promise<boolean>;
  // Every period of the Ticket, oldest first.
  periods(ticketId: string): Promise<readonly PeriodView[]>;
  // P7's progress latch: when an accepted progress Report last arrived for the Ticket's open period, if any.
  lastProgressAt(ticketId: string): Promise<number | undefined>;
  // The Main Session has no queued or running turn.
  mainIdle(): Promise<void>;
  // Durable's own view of whether this open still needs a running process (pi-durable's `Harness.wake().active`): some
  // task can run now or is running, or a reconcile pass (such as open's recovery) has not landed yet. Test-hook surface
  // only; nothing in production calls this.
  active(): boolean;
  // Compacts the Main Session now (reason "manual") and waits for the compaction task to settle. @slice S8
  compactMain(): Promise<void>;
  // The Main Session's model context: the summary text when its head is a compaction entry, the `/clear` header when it is
  // a reset, the message count and the characters.
  mainContext(): Promise<{ summary?: string; reset?: string; messages: number; chars: number }>;
  // How many compaction entries the Main Session's raw history holds.
  mainCompactions(): Promise<number>;
  // The messages of the Main Session's model context, oldest first, as role and text.
  mainMessages(): Promise<readonly { readonly role: string; readonly text: string }[]>;
  // The Main Session's stored text (Durable's `instructions` field): the core prompt, plus `mainPromptSuffix` when set.
  mainPrompt(): Promise<string | undefined>;
  // The Main Session's stored model, thinking level, and the Ticket Executor conversation's stored model and turn limit.
  mainSettings(): Promise<{ readonly model?: string; readonly thinkingLevel?: string }>;
  executorSettings(ticketId: string): Promise<{ readonly model?: string; readonly maxTurns?: number }>;
  // The Ticket's Executor conversation's stored text (Durable's `instructions` field): the profile's prompt, plus
  // `executorPromptSuffix`.
  executorPrompt(ticketId: string): Promise<string | undefined>;
  // The image stored under `ref`, exactly as `receive` kept it: a test reads back the one copy of a message's bytes.
  attachment(ref: string): Promise<StoredAttachment | undefined>;
  // The Trigger as its record keeps it (`triggerFromState`), so a test reads what a routing document holds, which is the
  // refs of its images and never their bytes.
  trigger(ref: string): Promise<Trigger | undefined>;
}

/** An attachment as the probe hands it over: the stored value without its document wrapper. */
export interface StoredAttachment {
  readonly ref: string;
  readonly mimeType: string;
  readonly data: string;
  readonly base64Length: number;
  readonly width: number;
  readonly height: number;
}

interface PeriodView {
  readonly reason: "start" | "resume" | "retry";
  readonly hasPrev: boolean;
  readonly status: "open" | "completed" | "dropped" | "stopped" | "faulted" | "failed";
}

export function createFailpoint(hooks?: PivotTestHooks): (name: FailpointName) => Promise<void> {
  const hook = hooks?.failpoint;
  if (!hook) return async () => {};
  const hits = new Map<FailpointName, number>();
  return async (name) => {
    const hit = (hits.get(name) ?? 0) + 1;
    hits.set(name, hit);
    await hook.call(hooks, name, hit);
  };
}
