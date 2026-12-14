// What the fake Executor and the contract share: the drafts a test scripts and the adapter shape a contract run takes.
// Kept apart so the fake and the contract each import this file and neither imports the other's types.
import type { ExecutorContext, ExecutorCore } from "../context.ts";
import type { ExecutorAPI } from "../extension.ts";
import type { InterviewInput, QuestionContext, ReportState } from "../report.ts";

/** One Report a scripted run sends: its state and text, plus the evidence, question and withdrawals that state takes. */
export interface ReportDraft {
  readonly state: ReportState;
  readonly text: string;
  readonly evidence?: string;
  readonly context?: QuestionContext;
  readonly interview?: InterviewInput;
  readonly question?: string;
  readonly blocking?: boolean;
  readonly withdraw?: readonly string[];
}

/** What a scripted run waits for or does besides reporting. */
export interface ScriptOptions {
  // The run waits for this before it reports: lets a test act while the Executor is still "working".
  readonly gate?: Promise<void>;
}

// What a test needs to steer the executor behind an adapter. For the fake it scripts reports; for the Durable Executor
// it scripts the faux model's tool calls.
export interface ExecutorDriver {
  // The next run for the Ticket (its `start`, then each `deliver`) ends with these Reports, in order.
  script(ticketId: string, reports: readonly ReportDraft[], options?: ScriptOptions): void;
  // Resolves when every started run has reported everything or was stopped.
  settle(): Promise<void>;
}

/** The Executor under test, the driver that steers it, and the hooks a contract run needs to build, restart and dispose it. */
export interface ExecutorContractAdapter {
  readonly extension: ExecutorAPI;
  readonly driver: ExecutorDriver;
  // Builds the context handed to the extension for one Ticket; default names a fake workDir and claim store under it. An
  // adapter whose extension drives the core's conversation supplies one with a conversation handle.
  contextFor?(core: ExecutorCore, ticketId: string): ExecutorContext;
  // A new extension object over the same backing state (the core's conversation, or wherever the executor runs), as after
  // a crash or an in-process reopen: the old object's memory is gone. Omit it when the adapter cannot model that.
  restart?(): Promise<ExecutorAPI>;
  dispose?(): Promise<void> | void;
}

/** Builds a fresh adapter for one contract case. */
export type MakeExecutorAdapter = () => ExecutorContractAdapter | Promise<ExecutorContractAdapter>;
