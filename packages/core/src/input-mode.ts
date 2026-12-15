// How a person's own message reaches a turn that is already going: the settings file's `input.mode`, carried to the two
// places a person's input enters a conversation (the Main Session's relay in receive.ts, and a Ticket's delivery in
// deliver.ts), and to the Executor that receives the delivery.

import { InboxDoc, LiveDoc, type ConversationId, type Tx } from "@earendil-works/pi-durable";

/** The person's choice of how their message reaches a running turn: wait for it (`queue`), or join it (`steer`). */
export type InputMode = "queue" | "steer";

/** The two modes and the per-message `other`, in the order a surface offers them. */
export const INPUT_CHOICES = ["queue", "steer", "other"] as const satisfies readonly InputChoice[];

/**
 * One message's own pick, when the person did not take the default: `other` is the mode the setting does not use, which is
 * what the console's Option+Enter sends. It is resolved at admission against the setting as it then stands, so a page that
 * has not read the setting still means "the opposite of the default".
 */
export type InputChoice = InputMode | "other";

/** The modes `input.mode` takes, in the order the settings screen offers them. */

/** The mode one message takes: its own choice when it names a mode, else the setting's, with `other` taking the other one. */
export function modeFor(choice: InputChoice | undefined, setting: InputMode | undefined): InputMode {
  if (choice === "queue" || choice === "steer") return choice;
  const fallback: InputMode = setting ?? "queue";
  return choice === "other" ? (fallback === "steer" ? "queue" : "steer") : fallback;
}

/**
 * One mode as Durable's own word for it, which is what an admission and a delivery carry. `modeFor` resolves the choice
 * first; an absent mode here is `queue`, the settings file's default and what Pivot did before the setting existed.
 */
export function whenBusyOf(mode: InputMode | undefined): "steer" | "followUp" {
  return mode === "steer" ? "steer" : "followUp";
}

/**
 * How long a run that is going may hold an automatic input before that input joins the run at its next boundary (#701),
 * in ms. A run younger than this finishes its thought first, as every run always did; a run that has outlasted it stops
 * holding the queue.
 *
 * Chosen from the measurement (2,721 Main admissions, 2026-11-26 to 2026-12-15): Main's runs are p50 7.0 s, p90 21.5 s
 * and p99 81.1 s, and the queued wait of an automatic input is the rest of the run it landed behind — a Report p50
 * 4.7 s and p90 22.6 s, an inbox note p50 12.1 s and p90 22.9 s, a job's end p50 20.5 s and p90 1.9 min, 91% of the
 * inbox notes and job ends over 5 s. 10 s sits between the p50 and the p90 of a run: the typical run is never
 * interrupted, and an input behind one of the long runs joins at the next boundary instead of waiting the rest of it.
 */
export const WAIT_BUDGET_MS = 10_000;

/**
 * The mode an input that is no person's own message is admitted with while `conversationId` has a run going (#701):
 * `followUp`, so the run finishes its thought, until that run has been going longer than `WAIT_BUDGET_MS`; then
 * `steer`, so the input joins the run at its next boundary instead of waiting for the rest of it. The run's age is read
 * from the entry its boundary placed first: its own timestamp is when the run started. A conversation with no run
 * going, and a run whose start is not recorded, read as `followUp` — Durable places an idle conversation's input at
 * once either way. A person's own message never comes here: it keeps `input.mode`.
 *
 * Nothing already queued for the run's end is overtaken: an input that arrived earlier and waits for that end (`followUp`)
 * keeps its place, so a Report behind one waits with it instead of jumping ahead. A queued `steer` is placed at a
 * boundary of its own, before this one, and a queued write at the next boundary, so neither holds a newcomer back.
 */
export async function automaticWhenBusy(tx: Tx, conversationId: ConversationId, now: number): Promise<"steer" | "followUp"> {
  if (queuedFollowUp((await tx.doc(InboxDoc, conversationId)).items)) return "followUp";
  const first = (await tx.doc(LiveDoc, conversationId)).run?.first;
  const started = first === undefined ? undefined : (await tx.entry(first))?.model?.[0]?.timestamp;
  return automaticMode(typeof started === "number" ? started : undefined, now);
}

/** Whether a conversation's inbox holds an input waiting for the run to end (`followUp`), which nothing may overtake. */
export function queuedFollowUp(items: readonly { readonly mode: string }[]): boolean {
  return items.some((item) => item.mode === "followUp");
}

/** The decision above over a run's start time already read (a task reads its own snapshot rather than a commit). */
export function automaticMode(runStartedAt: number | undefined, now: number): "steer" | "followUp" {
  return runStartedAt !== undefined && now - runStartedAt >= WAIT_BUDGET_MS ? "steer" : "followUp";
}
