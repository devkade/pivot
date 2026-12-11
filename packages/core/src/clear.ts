// `/clear`: a person starts the Main Session's context over, instead of compaction summaries of summaries piling up
// forever. The model's next request carries its system prompt and the ticket-state header and nothing else.
//
// Durable's `pi.reset` entry is the mechanism: an entry with `head: "self"` starts the active context at itself, so every
// earlier entry is outside the model's context while staying in the transcript. Nothing durable is lost, because none of
// it lived in the context: Tickets, Reports, Threads, the Inbox, open questions and the transcript are their own records,
// and `read_tickets` reads them. A message waiting in the queue survives too: a boundary places queued writes before
// queued inputs, so a Report or Trigger waiting behind the reset lands in the new context and is answered there.
//
// While Main is mid-run the reset is placed at that run's next boundary, and a boundary with tools ends the run
// `unanswered`: the request in flight is never aborted mid-answer, the text and tool results it already committed stay in
// the transcript, and what waited behind the reset answers in the new context. So an answer Main was still writing is left
// unfinished, which is what a person asking to start over is asking for.
//
// The header is built when the reset is admitted, so it names the Tickets as they stood then; its `asof=` line says when,
// and `read_tickets` is the current truth.
//
// Written with `Conversation.submit()` rather than `Conversation.reset()`: Pivot needs the submission's status (placed now,
// or queued for that boundary) and a request id, so a repeat of one command clears once. Durable's own `reset()` admits
// exactly this entry, without either.
import type { EntryDraft, Submission, SubmissionId } from "@earendil-works/pi-durable";
import { ResetEntry } from "@earendil-works/pi-durable";
import type { ClearInput, ClearResult } from "./api.ts";
import { readTicketSnapshot, renderClearHeader } from "./compaction.ts";
import { CTX } from "./ctx.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";

const REQUEST_ID_MAX = 200;
// A reset's request id, one namespace per door: a person's command (the HTTP route and the Core call) and a person's
// Trigger are found by their own names, so an id from one can never read as a repeat of the other.
const REQUEST_PREFIX = "clear:";
const TRIGGER_PREFIX = "clear-trigger:";

/** The request id of one person's command: a repeat of the same one clears once. */
export const clearRequestId = (requestId: string): string => `${REQUEST_PREFIX}${requestId}`;

function validRequestId(input: ClearInput): string {
  if (typeof input !== "object" || input === null) throw new CoreError("invalid_input", "clearMain: an input object is required");
  const { requestId } = input;
  if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > REQUEST_ID_MAX) {
    throw new CoreError("invalid_input", `clearMain: requestId must be a non-empty string of at most ${REQUEST_ID_MAX} characters`);
  }
  return requestId;
}

/** The request id of the reset a person's Trigger asks for. */
export const triggerClearRequestId = (triggerKey: string): string => `${TRIGGER_PREFIX}${triggerKey}`;

/** The header Main's new context starts with: the ticket-state snapshot, without the digest of what was said. */
export async function clearHeader(rt: Runtime): Promise<string> {
  return renderClearHeader(await readTicketSnapshot(rt));
}

/**
 * The entry that starts a context over. A caller that admits it inside its own commit (`receive` does, so the Trigger and
 * the reset are stored together) reads `clearHeader` before that commit: a Harness read inside it would wait on the line.
 */
export function resetEntry(header: string, at: number): EntryDraft {
  return { kind: ResetEntry.kind, head: "self", model: [{ role: "user", content: header, timestamp: at }] };
}

export async function clearMain(rt: Runtime, raw: ClearInput): Promise<ClearResult> {
  const requestId = clearRequestId(validRequestId(raw));
  const header = await clearHeader(rt);
  const at = rt.now();
  const submission = await rt.root.submit({ type: "write", requestId, entry: resetEntry(header, at) }, CTX);
  return { result: await placedNow(submission), at };
}

/** `queued`: Main is mid-run, or a queue waits for its boundary, so the reset lands there. `cleared`: it is placed now. */
async function placedNow(submission: Submission): Promise<ClearResult["result"]> {
  return (await submission.status(CTX)).status === "queued" ? "queued" : "cleared";
}

/**
 * What the reset a person's Trigger already admitted does, for `receive`: it admits inside its own commit, so it has only
 * the Trigger's key afterwards. `undefined` when nothing was admitted, which leaves the caller without an answer to send.
 */
export async function triggerClearResult(rt: Runtime, triggerKey: string): Promise<ClearResult["result"] | undefined> {
  const id = await rt.harness.commit(async (tx) => (await tx.submissionByRequest(rt.root.id, `${TRIGGER_PREFIX}${triggerKey}`))?.id, CTX);
  if (id === undefined) return undefined;
  const submission = await rt.harness.submission(id as SubmissionId, CTX);
  return submission === undefined ? undefined : placedNow(submission);
}
