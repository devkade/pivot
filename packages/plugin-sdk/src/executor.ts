// What the core lends an Executor plugin whose work runs in the core's Harness (the Durable Executor). The core creates and
// owns the conversation (ADR 0003: owned by the Ticket's task, sealed after the Ticket ends, only the core submits to it),
// so the plugin never sees Durable's Conversation, task ids, or storage (ADR 0006, 0007).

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

// pi-ai's ModelThinkingLevel, spelled here because the plugin API has no dependency on pi-ai (ADR 0007: models belong
// to the host). An Executor may narrow the host's level for its own Tickets; the core reads it with the host's as fallback.
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

// Plain data the core applies to the Ticket's conversation when it creates it. Names refer to Durable extensions the
// same plugin contributes through the `DurableExtensions` registry (see chord.ts). The model is not here: models belong
// to the host (ADR 0007).
export interface ExecutorAgentProfile {
  readonly extensions: readonly string[];
  // Appended to the session's prompt: the plugin's working rules and its self-check protocol.
  readonly instructions: string;
  // Directory the session's shell and file tools start in. The host maps it to an environment (ADR 0008).
  readonly workDir: string;
  // Tool rounds one run takes at most; a guard against a runaway session.
  readonly maxTurns?: number;
  // Overrides the host's thinking level for Tickets on this Executor.
  readonly thinkingLevel?: ThinkingLevel;
}
