// Where a Ticket's Executor conversation starts, and how it gets there: its own worktree of the repository Main named,
// else its own directory. The host runs git and hands back a path and the repository's context files (options.ts
// `Workspaces`); the prompt that names that place, and every later move into it, is composed here.
import { AgentDoc, configure } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";
import { profilePrompt, type ExecutorAgentProfile } from "@pivot/extension-api";
import { assignmentOf } from "./assignment.ts";
import { CTX } from "./ctx.ts";
import { TicketRecordDoc } from "./docs.ts";
import { appendPrompt, replaceWorkspaceFailed, reportLanguageLine, workDirText, workspaceFailedText, workspaceText } from "./messages.ts";
import { readPrompt } from "./prompt-files.ts";
import type { Runtime } from "./runtime-context.ts";
import type { TicketInput } from "./ticket-types.ts";

// A delivery has no task invocation whose signal could cut a git run short (Durable's signal belongs to a task's run), and
// a host that is asked for a signal needs one: this one never aborts. A worktree it makes is idempotent, so a message cut
// off there costs nothing to the next one.
const NOT_ABORTED = new AbortController().signal;

// Made before the start commit and again if that commit is lost to a crash: the host reuses a worktree already there. A
// workspace that cannot be made leaves the Executor in the Ticket's directory, told why, so it can report it.
export type Start = { readonly cwd: string; readonly line?: string; readonly context?: string; readonly failed?: true };

export async function startOf(runtime: Runtime, input: TicketInput, profile: ExecutorAgentProfile, signal: AbortSignal = NOT_ABORTED): Promise<Start> {
  const workspace = input.workspace;
  const workspaces = runtime.options.workspaces;
  if (workspace === undefined || workspaces === undefined) return { cwd: profile.workDir };
  try {
    const made = await workspaces.prepare({ ...workspace, workDir: profile.workDir }, signal);
    return { cwd: made.cwd, line: workspaceText(workspace.root, workspace.branch, made.base), context: made.context };
  } catch (error) {
    return { cwd: profile.workDir, line: workspaceFailedText(workspace.root, error instanceof Error ? error.message : String(error)), failed: true };
  }
}

// The prompt of a conversation that starts at `start`: the role's text, this Ticket's language, this Ticket's directory
// (the worktree when it has one), the workspace's line, the host's suffix, and the repository's own rules last, the way a
// project's rules sit below the instance's. The language is one line here, in the text every model call reads and no
// compaction takes away, rather than a sentence repeated on every Assignment and delivery (messages.ts
// `reportLanguageLine`).
export function instructionsOf(runtime: Runtime, profile: ExecutorAgentProfile, start: Start, reportLanguage?: string): string {
  const role = withReportLanguage(profilePrompt(profile), reportLanguage);
  return appendPrompt(
    appendPrompt(appendPrompt(appendPrompt(role, workDirText(start.cwd, profile.workDir)), start.line), runtime.options.executorPromptSuffix),
    start.context,
  );
}

// `text` with the Ticket's language line, or `text` itself when the Ticket names no language (an older record, or a
// message too short to tell): then the prompt is byte for byte what it was before the language existed.
function withReportLanguage(text: string, reportLanguage: string | undefined): string {
  return reportLanguage === undefined ? text : appendPrompt(text, reportLanguageLine(reportLanguage));
}

/**
 * The line a conversation's instructions gain, or undefined when they already say it (or the Ticket names no language). A
 * period resumed after the line was introduced, and a Ticket opened before it existed, both add it once this way, so an
 * upgrade does not leave Reports drifting back to the brief's language.
 *
 * A conversation that still carries the rule this line replaced is brought to the current one in the same write: the old
 * wording ("the language the person wrote in") sends a follow-up written in another language into that language, which is
 * the drift the line exists to stop.
 */
export function addedReportLanguage(instructions: string | undefined, reportLanguage: string | undefined): string | undefined {
  if (reportLanguage === undefined) return undefined;
  const line = reportLanguageLine(reportLanguage);
  const stored = instructions ?? "";
  const current = stored.replace(LEGACY_LANGUAGE_RULE, reportLanguageRule());
  if (current.includes(line)) return current === stored ? undefined : current;
  return current === "" ? line : appendPrompt(current, line);
}

// The rule the Executor's prompt stated before the language moved into a line of this prompt.
const LEGACY_LANGUAGE_RULE =
  "Write what the person reads from you (a Report's text, its questions and its progress reports) in the language the person wrote in; code, identifiers, commands, paths and quoted text stay as they are.";

// The rule prompts/executor.md states today, read from the file the Executor's prompt is built from so the two can never
// disagree.
function reportLanguageRule(): string {
  const rule = readPrompt("executor.md")
    .split("\n")
    .find((line) => line.startsWith("Write what the person reads from you"));
  if (rule === undefined) throw new Error("prompts/executor.md lost the line saying what to write the person's words in");
  return rule;
}

// What a conversation that already exists has to change to be where this period's workspace puts it: the worktree and the
// prompt that comes with it, or only the failure line when the worktree failed again for another reason. Absent when the
// conversation is already there, holding the reason it was given.
interface Placement {
  readonly start: Start;
  readonly change?: { readonly cwd?: string; readonly instructions?: string };
}

// A later period keeps its conversation's cwd and prompt, unless the worktree could not be made before and can now: then
// the conversation moves into it, so a cause the person fixed takes effect with the next period. A worktree that fails
// again for another reason swaps only that line, so the Executor never reports a cause already fixed and the rest of its
// prompt stays as it was created.
export async function placementOf(
  runtime: Runtime,
  input: TicketInput,
  lane: ConversationId | null,
  profile: ExecutorAgentProfile,
  signal: AbortSignal = NOT_ABORTED,
): Promise<Placement> {
  const start = await startOf(runtime, input, profile, signal);
  if (lane === null) return { start };
  const agent = await runtime.harness.snapshot(AgentDoc, lane, CTX);
  const language = addedReportLanguage(agent?.instructions, input.reportLanguage);
  // A Ticket with no workspace stays where it is; only the language line can be missing from its instructions.
  if (input.workspace === undefined) return language === undefined ? { start } : { start, change: { instructions: language } };
  if (agent?.cwd !== start.cwd) return { start, change: { cwd: start.cwd, instructions: instructionsOf(runtime, profile, start, input.reportLanguage) } };
  const current = language ?? agent.instructions ?? "";
  const swapped =
    start.failed === true && start.line !== undefined && !current.includes(start.line)
      ? replaceWorkspaceFailed(current, profile.workDir, input.workspace.root, start.line)
      : undefined;
  const changed = swapped ?? language;
  return changed === undefined ? { start } : { start, change: { instructions: changed } };
}

// The failure line sends the Executor to a `blocked` Report, and a blocked Report leaves its period open: the person's next
// message is a delivery into that period, so no start phase runs again to make the worktree. The card promises that message
// makes it and moves the Executor there (`workspace-failed`), so the delivery is where that happens. Only a conversation a
// failed start left in the Ticket's own directory is tried for a worktree, so a message to a Ticket working in its worktree
// runs no git. The language line is checked wherever the conversation is: a Ticket that already works in its worktree can
// still be one opened before the line existed, and that line is the only prompt change such a conversation needs.
export async function placeDelivered(runtime: Runtime, input: TicketInput, lane: ConversationId): Promise<void> {
  const profile = runtime.executors.of(input)?.extension.agentProfile?.(assignmentOf(input));
  if (profile === undefined) return;
  const agent = await runtime.harness.snapshot(AgentDoc, lane, CTX);
  if (agent === undefined) return;
  const tryingWorkspace = input.workspace !== undefined && runtime.options.workspaces !== undefined && agent.cwd === profile.workDir;
  if (!tryingWorkspace) {
    const instructions = addedReportLanguage(agent.instructions, input.reportLanguage);
    if (instructions === undefined) return;
    await runtime.harness.commit(async (tx) => { await configure(tx, lane, { instructions }); }, CTX);
    return;
  }
  const { change } = await placementOf(runtime, input, lane, profile);
  if (change === undefined) return;
  await runtime.harness.commit(async (tx) => {
    await configure(tx, lane, change);
    // The page reads a Report's files from the folder the Ticket records: when the conversation moves, the record moves with it.
    if (change.cwd !== undefined) {
      const record = await tx.doc(TicketRecordDoc, input.ticketId, null);
      record.workingDir = change.cwd;
    }
  }, CTX);
}
