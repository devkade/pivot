import type { ExecutorExtension } from "./extension.ts";

// What the core lends an Executor extension whose work runs in the core's Harness (the Durable Executor). The core creates and
// owns the conversation (owned by the Ticket's task, sealed after the Ticket ends, only the core submits to it),
// so the extension never sees Durable's Conversation, task ids, or storage.

export type RunStatus = "answered" | "unanswered" | "aborted";

export interface RunOutcome {
  readonly status: RunStatus;
  // True when a Report that answers (or fails) the run was accepted while this run was open. A `progress` heartbeat is not
  // one: a run that says "testing" once and then ends without a result still needs its nudge. A run that ends answered
  // without such a Report is the self-check's cue to nudge the session or report failed.
  readonly reported: boolean;
  // The session's last text, when it produced one.
  readonly text?: string;
}

export interface ExecutorRun {
  readonly outcome: Promise<RunOutcome>;
}

export interface ExecutorConversation {
  // Queues `input` as the session's next message and resolves once the core has durably accepted it, not when the run
  // ends. `submissionKey` names the input within this Ticket: the core derives the fixed Durable request id from it, so
  // submitting the same key again after Recovery runs nothing twice and returns the original run.
  // `whenBusy`: when a run is going, "steer" joins it at its next request, "followUp" (default) runs after it.
  submit(input: string, submissionKey: string, options?: { readonly whenBusy?: "steer" | "followUp" }): Promise<ExecutorRun>;
}

// pi-ai's ModelThinkingLevel, spelled here because the extension API has no dependency on pi-ai (models belong
// to the host). An Executor may narrow the host's level for its own Tickets; the core reads it with the host's as fallback.
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

// Plain data the core applies to the Ticket's conversation when it creates it. Names refer to Durable extensions the
// same extension contributes through the `DurableExtensions` registry (see chord.ts). The model is not here: models belong
// to the host.
// The profile's prompt text, under its name or the one it replaced. The two variants keep the text required at the type
// level: a profile that names neither does not compile.
interface ExecutorPromptText {
  // Appended to the session's prompt: the extension's working rules and its self-check protocol.
  readonly prompt: string;
  // The field this text was called before the rename to `prompt`. Still read when `prompt` is absent, so an Executor
  // extension built against the older SDK keeps working; new extensions define `prompt`. Read it through `profilePrompt`.
  // @deprecated use `prompt`
  readonly instructions?: string;
}

interface ExecutorPromptTextLegacyName {
  readonly prompt?: undefined;
  // @deprecated use `prompt`
  readonly instructions: string;
}

export type ExecutorAgentProfile = (ExecutorPromptText | ExecutorPromptTextLegacyName) & {
  readonly extensions: readonly string[];
  // Directory the session's shell and file tools start in. The host maps it to an environment.
  readonly workDir: string;
  // Tool rounds one run takes at most; a guard against a runaway session.
  readonly maxTurns?: number;
  // Overrides the host's thinking level for Tickets on this Executor.
  readonly thinkingLevel?: ThinkingLevel;
};

// The profile's prompt text, whichever name the extension used: `prompt`, or the deprecated `instructions` alias. An empty
// string when a profile gives neither, which the contract test refuses.
export function profilePrompt(profile: ExecutorAgentProfile): string {
  // The empty fallback is for a profile built in plain JavaScript, which the contract test then refuses.
  return profile.prompt ?? profile.instructions ?? "";
}

declare const pathBrand: unique symbol;
// A file inside a Ticket's work directory. Reserved for 07's `ticketPath`/`ClaimStore`, not built here; the brand exists
// so `Evidence.artifacts` has a real type to point at.
export type TicketPath = string & { readonly [pathBrand]: true };

// 09's completion seam needs "evidence with a minimum form" (07): a sentence a person can read, and optionally something
// they can open.
export interface Evidence {
  readonly summary: string;
  readonly artifacts?: readonly TicketPath[];
  readonly command?: { readonly run: string; readonly result: string };
}

// Today's Executor instance shape, reused as this attach point's own interface. Issue 07 extends it (maxSessions,
// ticketPath/ClaimStore, reconcile) and drops `name`/`health` once identity is the entry id alone.
export type ExecutorAPI = ExecutorExtension;
