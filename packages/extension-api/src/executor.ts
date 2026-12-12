import { isAbsolute, normalize, sep } from "node:path";

// What the core lends an Executor extension whose work runs in the core's Harness (the Durable Executor). The core creates and
// owns the conversation (owned by the Ticket's task, sealed after the Ticket ends, only the core submits to it),
// so the extension never sees Durable's Conversation, task ids, or storage.

/** A model input with inline base64 image parts, structurally compatible with Durable without a harness dependency. */
export type ExecutorInput = string | (ExecutorText | ExecutorImage)[];
export interface ExecutorText { readonly type: "text"; readonly text: string }
export interface ExecutorImage { readonly type: "image"; readonly data: string; readonly mimeType: string }

/** Deliberately drops image parts for text-only adapters; preserves text, attachment traces, order and spacing. */
export function inputText(input: ExecutorInput): string {
  return typeof input === "string" ? input : input.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
}

export type RunStatus = "answered" | "unanswered" | "aborted";

export interface RunOutcome {
  readonly status: RunStatus;
  // True when a Report that answers (or fails) the run was accepted while this run was open. A `progress` Report is not
  // one, including stored heartbeat/note Reports: a run that sends an interim batch and then ends without a
  // result still needs its nudge. A run that ends answered without such a Report is the self-check's cue to nudge the
  // session or report failed.
  readonly reported: boolean;
  // The session's last text, when it produced one.
  readonly text?: string;
  // Why an `unanswered` run ended without an answer, in the Harness's own words: `turn_limit` (a tool round reached the
  // conversation's `maxTurns`), `model_error`, `no_model`, `restart_limit`, and the rest. Absent when the core cannot say:
  // an `aborted` run, or a submission that never reached a run. `turn_limit` is not the session's decision to stop, so
  // the self-check continues such a run instead of nudging it; a `model_error` is resumed only when `detail` says it may pass.
  readonly reason?: string;
  // The provider's own words for a `model_error`, as the Harness recorded them. The self-check reads them to tell a
  // failure that may pass (rate limit, server error, connection) from one a resume cannot cure (context overflow).
  readonly detail?: string;
}

export interface ExecutorRun {
  readonly outcome: Promise<RunOutcome>;
}

export interface ExecutorConversation {
  // Queues `input` as the session's next message and resolves once the core has durably accepted it, not when the run
  // ends. `submissionKey` names the input within this Ticket: the core derives the fixed Durable request id from it, so
  // submitting the same key again after Recovery runs nothing twice and returns the original run.
  // `whenBusy`: when a run is going, "steer" joins it at its next request, "followUp" (default) runs after it.
  submit(input: ExecutorInput, submissionKey: string, options?: { readonly whenBusy?: "steer" | "followUp" }): Promise<ExecutorRun>;
  // Whether the messages the model reads at its next request still hold `text`: false once a compaction has folded the
  // message that carried it into a summary, and for a text never there.
  reads(text: string): Promise<boolean>;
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
// A file inside a Ticket's work directory. Only `ticketPath` mints one, so a tool can never be handed "../../.ssh" or
// an absolute path. A release verification found an unchecked absolute tool path writing into the work root.
export type TicketPath = string & { readonly [pathBrand]: true };
// Rejects "", an absolute path, and anything that normalizes outside the Ticket directory ("..", "a/../.."). `ticketId`
// names nothing in the returned string; it is here only so a refusal says which Ticket it was for.
export function ticketPath(ticketId: string, relative: string): TicketPath {
  if (relative === "" || isAbsolute(relative)) {
    throw new TypeError(`ticketPath: "${relative}" for Ticket ${ticketId} must be a non-empty relative path`);
  }
  const normalized = normalize(relative);
  if (normalized === ".." || normalized.startsWith(`..${sep}`) || isAbsolute(normalized)) {
    throw new TypeError(`ticketPath: "${relative}" for Ticket ${ticketId} escapes the Ticket's work directory`);
  }
  return normalized as TicketPath;
}

// 09's completion seam needs "evidence with a minimum form" (07): a sentence a person can read, and optionally something
// they can open.
export interface Evidence {
  readonly summary: string;
  readonly artifacts?: readonly TicketPath[];
  readonly command?: { readonly run: string; readonly result: string };
}
// The minimum form: a readable summary, and either an artifact or a command a person can check. Used by `ClaimStore.put`
// so a claim never carries evidence nobody could act on.
export function checkEvidence(evidence: Evidence): void {
  if (evidence.summary.trim() === "") throw new TypeError("evidence needs a summary a person can read");
  if ((evidence.artifacts === undefined || evidence.artifacts.length === 0) && evidence.command === undefined) {
    throw new TypeError("evidence needs an artifact or a command a person can check");
  }
}

// P6's claim file: written by the Executor, read after a restart (`<workDir>/claim.json`, one per Ticket), never in the
// db. `put` rejects a claim whose evidence fails `checkEvidence`.
export interface Claim {
  readonly assignment: number;
  readonly evidence: Evidence;
  readonly at: number;
}
export interface ClaimStore {
  read(assignment: number): Promise<Claim | undefined>;
  put(claim: Claim): Promise<void>;
}

// P7's progress signal, distinct from "time since the last Report": monotonic, so a repeat changes nothing.
export interface AssignmentProgress {
  /** Meaningful findings, decisions, scope changes or milestones collected since the previous interim report. */
  readonly text: string;
}
export type ProgressOutcome = "relayed" | "throttled" | "ignored";
