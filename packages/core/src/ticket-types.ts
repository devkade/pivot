import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { EntryId } from "@pivot/extension-api";
import type { EndingState, ImageState } from "./docs.ts";
import type { TicketWorkspace } from "./options.ts";

// How a period ended. `failed` and `faulted` leave the Ticket retryable: the Executor reported it could not do the work, or
// the host's restart limit was hit.
export type Ended = "completed" | "dropped" | "stopped" | "faulted" | "failed";

// What an ending Report makes the period: the Ticket's finished outcome.
export type Finished = Extract<Ended, "completed" | "dropped" | "failed">;

export const endedAs = (state: EndingState | undefined): Finished => (state === "dropped" ? "dropped" : state === "failed" ? "failed" : "completed");

/**
 * What reopened an ended Ticket: the Trigger that asked for it (a person's message, a schedule's fire, a Source's
 * delivery), or Main's own note (#692), which has no Trigger behind it and so carries its own time.
 */
export type TriggerResume = {
  readonly source: { readonly entry: EntryId };
  readonly triggerId: string;
  readonly threadKey: string;
  // resumeText(trigger, after, extra): the Assignment's brief.
  readonly text: string;
  readonly images?: ImageState[];
  readonly after: Exclude<Ended, "stopped">;
  // What Main added to the resuming delivery (its reading; the triggerRef it quoted). Absent when it added nothing.
  readonly context?: string;
  readonly pointsAt?: string;
};

/** Main's own note (#692) reopened an ended Ticket: no Trigger stands behind it, so it carries its own time. */
export type MainResume = {
  // The note's own name in the Ticket's record (`TicketRecordValue.notes`) and the moment it resumed the Ticket.
  readonly main: { readonly key: string; readonly at: number };
  readonly threadKey: string;
  // mainResumeText(key, text, after): the Assignment's brief.
  readonly text: string;
  readonly after: Exclude<Ended, "stopped">;
};

/** Either kind of resume: a Trigger's message, or Main's own note. */
export type TicketResume = TriggerResume | MainResume;

/** Whether Main's own note reopened the Ticket, rather than a Trigger. */
export const isMainResume = (resume: TicketResume): resume is MainResume => "main" in resume;

export type TicketInput = {
  ticketId: string;
  // A concise name in the person's language, preserved across periods.
  title?: string;
  source: { entry: EntryId };
  triggerId: string;
  index: number;
  startThread: string;
  openingTask?: number;
  // The facts of the start, copied unchanged into every period's input.
  brief: string;
  // One shell command that must pass before a `ready` Report is recorded (done-check.ts): the Ticket's own check, such as
  // `pnpm run check:static`. A failing check hands its output end back to the session; after MAX_DONE_CHECK_REFUSALS
  // refusals the next ready Report is accepted with the failure attached as evidence. Copied across periods, so a resumed
  // period measures the same command. Absent: the Ticket has no gate.
  doneWhen?: string;
  // The opening Trigger's images. Bytes live only in attachment documents and conversation entries.
  images?: ImageState[];
  // The language the person writes in, as a code such as `ko` (language.ts): the instance's `reportLanguage` when it names
  // one, else the language of the message that opened the Ticket. Absent in older records and for a message too short to
  // tell, when the Executor's own prompt decides. Copied across periods, so a resumed period reports in the same language.
  reportLanguage?: string;
  // The readable half of the Ticket's display id (`<slug>-<ticketId>`), fixed here once so a later title edit cannot
  // rename the Ticket. "" when the title had no ASCII letters: the Ticket is then shown by its id alone. Absent on
  // records written before slugs existed; readers derive one from `brief` (`slugOfTicket` in slug.ts).
  slug?: string;
  // The Executor this Ticket runs on: an entry id or BUILTIN_EXECUTOR_ID. Resume and retry periods copy it, so Recovery,
  // `deliver` and `stop` reach the same Executor after a restart. Absent in older records: read as the default.
  executor?: string;
  // A model the person requested for this Ticket. Copied across periods; absent follows the configured Executor.
  model?: ModelRef;
  // A thinking level the person requested for this Ticket. Copied across periods; absent follows the Executor's own level.
  thinkingLevel?: ModelThinkingLevel;
  // The repository the Ticket works in, made into its own worktree when its first conversation is created. Absent: the
  // Executor starts in the Ticket's directory, as before workspaces existed.
  workspace?: TicketWorkspace;
  // Durable task id of the previous period's Ticket task; null in the first period.
  prev: number | null;
  // Executor conversation this period reuses; null in the first period (its start phase creates it).
  lane: number | null;
  // Assignments of earlier periods; 0 in the first period.
  base: number;
  resume: null | TicketResume;
  // A period started by `retry` after the previous period faulted (S6). Absent in older records, read as null.
  // `compact`: the previous period's newest run ended because the provider refused the request for its size (#341), so the
  // start phase compacts the reused conversation before it hands over the new Assignment.
  // Keep the latest image Resume across retries: handoff replays it only if the lane no longer reads its text.
  retry?: null | { text: string; after: "faulted" | "failed"; compact?: true; resume?: NonNullable<TicketInput["resume"]> };
};

// `settle`: the period is decided; it sleeps on its settle signal, however long that takes, and then seals its outcome.
export type TicketCheckpoint = { phase: "start" } | { phase: "settle"; lane: number | null };

export type TicketResult = {
  state: EndingState;
  text: string;
  evidence: string | null;
  endedAt: number;
  // The ending Report's place in the Ticket's report count and the time the core accepted it; absent on a period
  // sealed before they were carried, when `endedAt` is all there is.
  seq?: number;
  receivedAt?: number;
};
