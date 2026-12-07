// Compaction on a person's request (`Core.compact`, `Core.abortCompaction`, `read({ kind: "compaction" })`).
//
// It goes through Durable's own manual compaction (`Conversation.compact`), so Main's `beforeCompact` hook still writes
// the ticket-state snapshot and an Executor conversation still gets Durable's one summarizer call. Pivot adds a record
// per request around it: committed before Durable admits the task (so a crash in between is finished by Recovery and a
// repeat never starts a second one), then followed to its end in memory, and again by Recovery after a restart.
import type { Message } from "@earendil-works/pi-ai";
import { calculateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import { LiveDoc, type CompactionResult, type ContextView, type Conversation, type ConversationId, type LiveState, type TaskId, type TaskOutcome } from "@earendil-works/pi-durable";
import type {
  AbortCompactionResult,
  CompactInput,
  CompactionRequestState,
  CompactionRequestView,
  CompactionStatus,
  CompactResult,
  ConversationRef,
  RunningCompaction,
} from "./api.ts";
import { conversationOf, validConversationRef } from "./conversations.ts";
import { CTX } from "./ctx.ts";
import { CompactionIndexDoc, CompactionRequestDoc, type CompactionRequestRecord } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";

export const COMPACT_INSTRUCTIONS_MAX = 2000;
const REQUEST_ID_MAX = 200;
// Admissions and aborts run one at a time, so "is one running?" and the record that says so cannot interleave.
const COMPACT_LOCK = "compaction:request";
// Compaction tasks Recovery reads back to find the one a request admitted just before a crash.
const ADOPT_SCAN = 20;
// Durable's compaction task kind (`CompactionTask`'s name), which a task scan filters on.
const COMPACTION_KIND = "pi.compaction";

interface ValidInput {
  readonly ref: ConversationRef;
  readonly requestId: string;
  readonly instructions?: string;
}

// The host's HTTP server validates its own arguments; this guards the js caller that is not one.
function validInput(input: CompactInput): ValidInput {
  if (typeof input !== "object" || input === null) throw new CoreError("invalid_input", "compact: an input object is required");
  const { requestId, instructions } = input;
  if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > REQUEST_ID_MAX) {
    throw new CoreError("invalid_input", `compact: requestId must be a non-empty string of at most ${REQUEST_ID_MAX} characters`);
  }
  if (instructions !== undefined && (typeof instructions !== "string" || instructions.trim() === "" || instructions.length > COMPACT_INSTRUCTIONS_MAX)) {
    throw new CoreError("invalid_input", `compact: instructions must be non-empty text of at most ${COMPACT_INSTRUCTIONS_MAX} characters`);
  }
  const ref = validConversationRef(input.conversation ?? "main", "compact");
  return { ref, requestId, ...(instructions === undefined ? {} : { instructions: instructions.trim() }) };
}

/**
 * Tokens the next request over `view` would carry, as Durable's own threshold check counts them: the newest response's
 * reported context, plus estimates of the messages after it; without one, estimates of every message.
 */
export function contextTokens(view: ContextView): number {
  const after = view.head?.id ?? Number.NEGATIVE_INFINITY;
  let measured: Message | undefined;
  for (let index = view.entries.length - 1; index >= 0 && measured === undefined; index -= 1) {
    if ((view.entries[index]?.id ?? after) <= after) continue;
    measured = view.contributions[index]?.findLast((message) => message.role === "assistant" && calculateContextTokens(message.usage) > 0);
  }
  const from = measured === undefined ? 0 : view.messages.lastIndexOf(measured) + 1;
  let tokens = measured?.role === "assistant" ? calculateContextTokens(measured.usage) : 0;
  for (const message of view.messages.slice(from)) tokens += estimateMessageTokens(message);
  return tokens;
}

const tokensOf = async (conversation: Conversation): Promise<number> => contextTokens(await conversation.context(CTX));

function viewOf(record: Readonly<CompactionRequestRecord>): CompactionRequestView {
  return {
    requestId: record.requestId,
    conversation: record.ref === "main" ? "main" : { ticketId: record.ref.ticketId },
    state: record.state,
    startedAt: record.startedAt,
    ...(record.endedAt === null ? {} : { endedAt: record.endedAt }),
    tokensBefore: record.tokensBefore,
    ...(record.tokensAfter === null ? {} : { tokensAfter: record.tokensAfter }),
    ...(record.instructions === null ? {} : { instructions: record.instructions }),
    ...(record.error === null ? {} : { error: record.error }),
  };
}

function runningOf(live: Readonly<LiveState> | undefined): RunningCompaction[] {
  return (live?.compactions ?? []).map((status) => ({
    trigger: status.trigger,
    blocking: status.blocking,
    attempt: status.attempt,
    ...(status.retry === undefined ? {} : { retry: { at: status.retry.at, error: status.retry.error } }),
  }));
}

const refOf = (ref: ConversationRef): CompactionRequestRecord["ref"] => (ref === "main" ? "main" : { ticketId: ref.ticketId });
const refText = (ref: CompactionRequestRecord["ref"]): string => (ref === "main" ? "main" : ref.ticketId);

type Admission = { readonly kind: "recorded" | "repeat"; readonly view: CompactionRequestView } | { readonly kind: "busy"; readonly running: RunningCompaction[] };

// One commit: refuse while a compaction runs here (Durable's or a request of ours not admitted yet), else record the request.
async function record(rt: Runtime, conversation: Conversation, input: ValidInput, tokensBefore: number, taskFloor: number): Promise<Admission> {
  return rt.harness.commit(async (tx): Promise<Admission> => {
    const index = await tx.doc(CompactionIndexDoc);
    const running = runningOf(await tx.doc(LiveDoc, conversation.id));
    if (running.length > 0 || index.pending.some((pending) => pending.conversationId === conversation.id)) return { kind: "busy", running };
    const stored = await tx.doc(CompactionRequestDoc, input.requestId, null);
    if (stored.requestId !== "") return { kind: "repeat", view: viewOf(stored) };
    Object.assign(stored, {
      requestId: input.requestId,
      conversationId: conversation.id,
      ref: refOf(input.ref),
      instructions: input.instructions ?? null,
      startedAt: rt.now(),
      tokensBefore,
      taskFloor,
    } satisfies Partial<CompactionRequestRecord>);
    index.pending.push({ requestId: input.requestId, conversationId: conversation.id });
    index.latest[String(conversation.id)] = input.requestId;
    return { kind: "recorded", view: viewOf(stored) };
  }, CTX);
}

// Durable admits the task; its id goes on the record in the next commit.
async function admit(rt: Runtime, conversation: Conversation, requestId: string, instructions: string | undefined): Promise<void> {
  const taskId = await conversation.compact(instructions, CTX);
  await rt.failpoint("compact.after-admit");
  await rt.harness.commit(async (tx) => {
    const stored = await tx.doc(CompactionRequestDoc, requestId, null);
    stored.taskId = taskId;
  }, CTX);
}

export async function compact(rt: Runtime, raw: CompactInput): Promise<CompactResult> {
  const input = validInput(raw);
  return rt.lock(COMPACT_LOCK, async (): Promise<CompactResult> => {
    const seen = await rt.harness.snapshot(CompactionRequestDoc, input.requestId, CTX);
    if (seen !== undefined && seen.requestId !== "") return { result: "repeat", compaction: viewOf(seen) };
    const conversation = await conversationOf(rt, input.ref, "compact");
    if (conversation === undefined) throw new CoreError("unavailable", "compact: the Ticket's Executor conversation does not exist yet");
    if ((await conversation.agent(CTX)).model === undefined) return { result: "no_model" };
    const admission = await record(rt, conversation, input, await tokensOf(conversation), await newestCompaction(rt, conversation.id));
    if (admission.kind === "busy") return { result: "busy", running: admission.running };
    if (admission.kind === "repeat") return { result: "repeat", compaction: admission.view };
    rt.emit({ kind: "compaction", conversation: refText(refOf(input.ref)), requestId: input.requestId, state: "requested", tokensBefore: admission.view.tokensBefore });
    await rt.failpoint("compact.after-record");
    await admit(rt, conversation, input.requestId, input.instructions);
    follow(rt, input.requestId);
    return { result: "started", compaction: admission.view };
  });
}

/** How a compaction a caller waited for ended: only `compacted` says the context it will read is smaller. */
export type CompactionOutcome =
  | { readonly kind: "compacted" }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "aborted" }
  | { readonly kind: "nothing"; readonly error?: string }
  | { readonly kind: "busy" }
  | { readonly kind: "no_model" };

/**
 * Admits one request and waits for it to end, for a caller that must see the conversation shrink before it goes on: a
 * retry of a run the provider refused for size. The caller must check the outcome: a request that ended failed or
 * aborted leaves the context as it was, and only `compacted` says the next request is smaller.
 *
 * Before admitting, every request of this conversation left running by a crash is adopted under the admission lock: the
 * process may have died between the request's first commit and the one linking its task, and Recovery runs assignments
 * before compactions, so this caller cannot rely on that order. Adoption is the same work Recovery does, so either side
 * can be the one that adopts, and neither starts a second task.
 *
 * A compaction already running in the conversation (Durable's threshold one) is waited for; if it shrank the context the
 * request is not made, and if it did not, admission is tried again a bounded number of times.
 */
export async function compactNow(rt: Runtime, ref: ConversationRef, requestId: string): Promise<CompactionOutcome> {
  const conversation = await conversationOf(rt, ref, "compact");
  if (conversation === undefined) throw new CoreError("unavailable", "compact: the Ticket's Executor conversation does not exist yet");
  await adoptPending(rt, conversation);
  const before = await tokensOf(conversation);
  for (let attempt = 0; attempt < BUSY_RETRIES; attempt += 1) {
    const result = await compact(rt, { conversation: ref, requestId });
    if (result.result === "no_model") return { kind: "no_model" };
    if (result.result === "busy") {
      await waitForCompactions(rt, conversation);
      if ((await tokensOf(conversation)) < before) return { kind: "compacted" };
      continue;
    }
    await settle(rt, requestId);
    const stored = await rt.harness.snapshot(CompactionRequestDoc, requestId, CTX);
    if (stored === undefined) return { kind: "failed", error: "the compaction request is no longer recorded" };
    if (stored.state === "running") return { kind: "busy" };
    if (stored.state === "nothing" && (await tokensOf(conversation)) < stored.tokensBefore) {
      // This request had nothing to cut, but something else (a threshold compaction) shrank the context meanwhile.
      return { kind: "compacted" };
    }
    return outcomeOf(stored);
  }
  return { kind: "busy" };
}

// How many times a request is admitted again after a compaction that ran in the conversation did not shrink it.
const BUSY_RETRIES = 3;

// Every request of the conversation a crash left without a task, adopted or admitted now: Recovery's own step, done here
// because Recovery runs assignments before compactions.
async function adoptPending(rt: Runtime, conversation: Conversation): Promise<void> {
  await rt.lock(COMPACT_LOCK, async () => {
    const index = await rt.harness.snapshot(CompactionIndexDoc, CTX);
    for (const pending of index?.pending ?? []) {
      if (pending.conversationId !== conversation.id) continue;
      const stored = await rt.harness.snapshot(CompactionRequestDoc, pending.requestId, CTX);
      if (stored !== undefined && stored.state === "running" && stored.taskId === null) await readmit(rt, stored);
    }
  });
}

function outcomeOf(record: Readonly<CompactionRequestRecord>): CompactionOutcome {
  switch (record.state) {
    case "compacted":
      return { kind: "compacted" };
    case "aborted":
      return { kind: "aborted" };
    case "nothing":
      return { kind: "nothing", ...(record.error === null ? {} : { error: record.error }) };
    case "failed":
      return { kind: "failed", error: record.error ?? "the compaction failed" };
    default:
      return { kind: "busy" };
  }
}

// Every compaction running in the conversation now, Durable's own included, to its end.
async function waitForCompactions(rt: Runtime, conversation: Conversation): Promise<void> {
  const live = await rt.harness.snapshot(LiveDoc, conversation.id, CTX);
  for (const status of live?.compactions ?? []) await rt.harness.waitForTask(status.taskId, CTX);
}

interface Ending {
  readonly state: Exclude<CompactionRequestState, "running">;
  readonly error?: string;
}

// What the settled task means for the request. A summary placed through a write that settled `unanswered` (a newer
// compaction already cut further) left this context as the newer one made it: nothing of this request's.
async function endingOf(rt: Runtime, outcome: TaskOutcome<CompactionResult> | undefined): Promise<Ending> {
  if (outcome === undefined) return { state: "failed", error: "the compaction task is no longer recorded" };
  if (outcome.status === "aborted") return { state: "aborted" };
  if (outcome.status === "orphaned") return { state: "failed", error: outcome.reason };
  if (outcome.status !== "completed") return { state: "failed", error: outcome.error.message };
  const { entryId, submissionId } = outcome.result;
  if (submissionId === undefined) return { state: entryId === undefined ? "nothing" : "compacted" };
  const placed = await (await rt.harness.submission(submissionId, CTX))?.wait(CTX);
  if (placed === undefined || placed.status === "done") return { state: "compacted" };
  if (placed.reason === "aborted") return { state: "aborted" };
  return { state: "nothing", error: `the summary was not placed: ${placed.reason ?? "unanswered"}` };
}

/** Waits for the request's task to end and records how it ended, once. Safe to call twice: the second records nothing. */
async function settle(rt: Runtime, requestId: string): Promise<void> {
  const stored = await rt.harness.snapshot(CompactionRequestDoc, requestId, CTX);
  if (stored === undefined || stored.state !== "running" || stored.taskId === null) return;
  const task = await rt.harness.waitForTask(stored.taskId as TaskId<CompactionResult>, CTX);
  const ending = await endingOf(rt, task.state.outcome);
  const conversation = await rt.harness.conversation(stored.conversationId as ConversationId, CTX);
  const tokensAfter = conversation === undefined ? null : await tokensOf(conversation);
  const changed = await rt.harness.commit(async (tx) => {
    const current = await tx.doc(CompactionRequestDoc, requestId, null);
    if (current.state !== "running") return false;
    Object.assign(current, { state: ending.state, endedAt: rt.now(), tokensAfter, error: ending.error ?? null } satisfies Partial<CompactionRequestRecord>);
    const index = await tx.doc(CompactionIndexDoc);
    index.pending = index.pending.filter((pending) => pending.requestId !== requestId);
    return true;
  }, CTX);
  if (!changed) return;
  const after = tokensAfter === null ? {} : { tokensAfter };
  rt.emit({ kind: "compaction", conversation: refText(stored.ref), requestId, state: ending.state, tokensBefore: stored.tokensBefore, ...after });
}

// In memory only: a close interrupts the wait, and Recovery follows the request again at the next open.
function follow(rt: Runtime, requestId: string): void {
  void settle(rt, requestId).catch(() => undefined);
}

// The newest compaction task of a conversation, of any trigger; 0 when it never had one.
async function newestCompaction(rt: Runtime, conversationId: ConversationId): Promise<number> {
  const page = await rt.harness.commit((tx) => tx.scanTasks({ conversationId, kind: COMPACTION_KIND, order: "descending" }, 1), CTX);
  return page.items[0]?.id ?? 0;
}

/**
 * At open, every request still running: one whose task id was never recorded (the process died between the commits)
 * adopts the first manual compaction admitted after it, running or ended, or is admitted now; then each is followed again.
 */
export async function recoverCompactions(rt: Runtime): Promise<void> {
  const index = await rt.harness.snapshot(CompactionIndexDoc, CTX);
  for (const { requestId } of index?.pending ?? []) {
    try {
      const stored = await rt.harness.snapshot(CompactionRequestDoc, requestId, CTX);
      if (stored?.taskId === null) await readmit(rt, stored);
      follow(rt, requestId);
    } catch (error) {
      rt.reportExtension(error);
    }
  }
}

async function readmit(rt: Runtime, stored: Readonly<CompactionRequestRecord>): Promise<void> {
  const conversation = await rt.harness.conversation(stored.conversationId as ConversationId, CTX);
  if (conversation === undefined) return;
  const page = await rt.harness.commit((tx) => tx.scanTasks({ conversationId: conversation.id, kind: COMPACTION_KIND, order: "descending" }, ADOPT_SCAN), CTX);
  const adopted = page.items.findLast((task) => task.id > stored.taskFloor && (task.input as { reason?: string }).reason === "manual");
  if (adopted === undefined) return admit(rt, conversation, stored.requestId, stored.instructions ?? undefined);
  await rt.harness.commit(async (tx) => {
    (await tx.doc(CompactionRequestDoc, stored.requestId, null)).taskId = adopted.id;
  }, CTX);
}

async function lastOf(rt: Runtime, conversationId: ConversationId): Promise<CompactionRequestView | undefined> {
  const requestId = (await rt.harness.snapshot(CompactionIndexDoc, CTX))?.latest[String(conversationId)];
  const stored = requestId === undefined ? undefined : await rt.harness.snapshot(CompactionRequestDoc, requestId, CTX);
  return stored === undefined || stored.requestId === "" ? undefined : viewOf(stored);
}

// A request whose summary is made but waits for a busy conversation's next boundary: its write is withdrawn instead.
async function withdrawSummary(rt: Runtime, requestId: string): Promise<boolean> {
  const stored = await rt.harness.snapshot(CompactionRequestDoc, requestId, CTX);
  if (stored?.state !== "running" || stored.taskId === null) return false;
  const outcome = (await rt.harness.getTask(stored.taskId as TaskId<CompactionResult>, CTX))?.state.outcome;
  const submissionId = outcome?.status === "completed" ? outcome.result.submissionId : undefined;
  if (submissionId === undefined) return false;
  return (await (await rt.harness.submission(submissionId, CTX))?.abort(CTX)) === "aborted";
}

export async function abortCompaction(rt: Runtime, input: { readonly conversation?: ConversationRef } | undefined): Promise<AbortCompactionResult> {
  const ref = validConversationRef(input?.conversation ?? "main", "abortCompaction");
  const conversation = await conversationOf(rt, ref, "abortCompaction");
  if (conversation === undefined) return { aborted: 0, blocking: 0 };
  return rt.lock(COMPACT_LOCK, async () => {
    const running = (await rt.harness.snapshot(LiveDoc, conversation.id, CTX))?.compactions ?? [];
    const stoppable = running.filter((status) => !status.blocking).map((status) => status.taskId);
    // p2's pattern: mark every one, then wait for each task to settle, so the answer is the state after the abort.
    for (const taskId of stoppable) await rt.harness.abortTask(taskId, CTX);
    for (const taskId of stoppable) await rt.harness.waitForTask(taskId, CTX);
    const pending = ((await rt.harness.snapshot(CompactionIndexDoc, CTX))?.pending ?? []).filter((item) => item.conversationId === conversation.id);
    let withdrawn = 0;
    for (const each of pending) withdrawn += (await withdrawSummary(rt, each.requestId)) ? 1 : 0;
    for (const each of pending) await settle(rt, each.requestId);
    const last = await lastOf(rt, conversation.id);
    return { aborted: stoppable.length + withdrawn, blocking: running.length - stoppable.length, ...(last === undefined ? {} : { last }) };
  });
}

export async function readCompaction(rt: Runtime, ref: ConversationRef): Promise<CompactionStatus | undefined> {
  const conversation = await conversationOf(rt, ref, "read");
  if (conversation === undefined) return undefined;
  const live = await rt.harness.snapshot(LiveDoc, conversation.id, CTX);
  const last = await lastOf(rt, conversation.id);
  const failure = live?.compactionFailure;
  return {
    conversation: ref,
    tokens: await tokensOf(conversation),
    running: runningOf(live),
    ...(last === undefined ? {} : { last }),
    ...(failure === undefined ? {} : { failure: { trigger: failure.trigger, error: failure.error } }),
  };
}
