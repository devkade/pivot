// Observation records for investigation (issue #695, on T-350's profile design). Durable state and telemetry spans held the
// facts, but the questions an investigator asks first — which mode a message took, where it was really placed, how long it
// waited queued, what shape a tool result had, how often a provider was retried, why a Ticket sat idle — could only be
// derived by hand from unrelated records. Each answer is now one telemetry span with a fixed name and fixed attributes,
// recorded at the transition itself, with the same names and keys in both profiles.
//
// Records carry ids, enums, counts and durations only. Message and tool text is never stored in the `prod` profile; the
// `dev` profile adds a short `text.sample` under the same record name, for a test instance that opted in.
//
// Links: a record links to the span its event happened under (the admission carrier a submission record carries, the task
// that appended an entry), so a trace walk moves along trigger → submission → run → tool without pairing by timestamp.
import type { CommitPublication, ConversationId, EntryRecord, Harness, JsonObject, SubmissionRecord, TaskRecord } from "@earendil-works/pi-durable";
import type { SpanAttributes, TelemetryCarrier, TelemetryContext } from "@earendil-works/pi-telemetry";

/** Which fields a profile keeps: `dev` adds short content samples, `prod` never stores message text. */
export type ObservationProfile = "dev" | "prod";

/** One submission's admission, placement or end, with the queue wait it measured. */
export const SUBMISSION_RECORD = "pivot.submission";
/** One committed tool result: its shape, blocks, error flag and size. */
export const TOOL_RESULT_RECORD = "pivot.tool.result";
/** One run task: a model generation or a tool call, as it is created and as it ends. */
export const RUN_RECORD = "pivot.run";
/** One provider error that Durable scheduled a retry for: the failed attempt and its backoff. */
export const PROVIDER_RETRY_RECORD = "pivot.provider.retry";
/** One interval a live Ticket period spent with no run going, and why it waited. */
export const TICKET_IDLE_RECORD = "pivot.ticket.idle";
/** Retries counted by role (Main or Executor), the same events the retry records describe. */
export const PROVIDER_RETRIES_METRIC = "pivot.provider.retries";

// A dev sample is a prefix, never the whole text: enough to recognize the message, small enough to keep records cheap.
const SAMPLE_CHARS = 120;

/** One mode's resolution at admission: what was chosen, what `input.mode` said, and what the message carried. */
export interface InputFacts {
  /** The message's own pick (`other` for the alternate shortcut); `default` when the message had none. */
  readonly choice: "queue" | "steer" | "other" | "default";
  /** `input.mode` as it stood at this admission. */
  readonly setting: "queue" | "steer";
  /** The mode the message resolved to. */
  readonly mode: "queue" | "steer";
  /** Durable's word for the mode the admission carried. */
  readonly whenBusy: "steer" | "followUp";
}

/** What the core records for investigation: the profile in force, the admissions it made, and how to detach. */
export interface Observations {
  readonly profile: ObservationProfile;
  /** Remember one admission the core made, so the submission records Durable publishes name its mode and its message. */
  admitted(request: string, facts: { readonly whenBusy: "steer" | "followUp"; readonly trigger?: string }): void;
  /** The attributes a record keeps for a piece of content: its length always, a short sample only in `dev`. */
  content(attributes: SpanAttributes, text: string | undefined): SpanAttributes;
  detach(): void;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const numberOf = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const stringOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * What kind of input a `pivot.submission` record was: which queue its request key names, and for a relayed message the
 * Source that raised it. Every kind is admitted in one place: `relay:` (receive.ts), `report:` (report.ts), `inbox:`
 * (inbox.ts), `job:` (job-task.ts, a job Main owns), `user-notice:` (receive.ts's hand-over notice), `ticket:`
 * (create-ticket.ts), and an Executor's `exec:<ticket>:…` Assignment, delivery or self-check submission. A key nothing
 * names is `other`; a record written before `trigger` was recorded still reads as a relayed message, as `person`.
 */
export type SubmissionKind = "person" | "watchdog" | "schedule" | "report" | "inbox" | "job" | "notice" | "ticket" | "delivery" | "assign" | "nudge" | "other";

/** The kind of one `pivot.submission` record, from its request key and the trigger it carried; `other` when nothing names it. */
export function submissionKindOf(request: unknown, trigger?: unknown): SubmissionKind {
  const key = stringOf(request) ?? "";
  if (key.startsWith("report:")) return "report";
  if (key.startsWith("inbox:")) return "inbox";
  if (key.startsWith("ticket:")) return "ticket";
  if (key.startsWith("user-notice:") || key.startsWith("delivery-fault:")) return "notice";
  if (key.startsWith("relay:")) {
    const source = stringOf(trigger)?.split(":")[0] ?? "";
    if (source.startsWith("watchdog")) return "watchdog";
    if (source.startsWith("schedule")) return "schedule";
    return "person";
  }
  if (key.startsWith("job:") || key.includes(":deliver:job:")) return "job";
  if (key.includes(":assign:")) return "assign";
  if (key.includes(":deliver:")) return "delivery";
  if (key.includes(":nudge:") || key.includes(":continue:") || key.includes(":resume:") || key.startsWith("reply-nudge:") || key.startsWith("loop-")) return "nudge";
  return "other";
}

/** What a tool result's content was, as #640's empty error result needed told apart from a missing one. */
export interface ToolResultShape {
  readonly shape: "none" | "empty-blocks" | "empty-text" | "text" | "other";
  readonly blocks: number;
  readonly text: string;
  readonly toolName?: string;
  readonly callId?: string;
  readonly isError: boolean;
}

/** The shape of a committed tool result entry, as #640 needed told apart from a missing one. */
export function toolResultShape(entry: EntryRecord): ToolResultShape {
  const message = entry.model?.[0] as { role?: string; toolName?: string; toolCallId?: string; isError?: boolean; content?: unknown } | undefined;
  const toolName = stringOf(message?.toolName);
  const callId = stringOf(message?.toolCallId);
  const base = { ...(toolName === undefined ? {} : { toolName }), ...(callId === undefined ? {} : { callId }), isError: message?.isError === true };
  const content = message?.content;
  if (content === undefined || content === null) return { ...base, shape: "none", blocks: 0, text: "" };
  if (typeof content === "string") return { ...base, shape: content === "" ? "empty-text" : "text", blocks: 1, text: content };
  if (!Array.isArray(content)) return { ...base, shape: "other", blocks: 0, text: "" };
  const text = content.flatMap((part) => (isObject(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("");
  const images = content.filter((part) => isObject(part) && part.type === "image").length;
  if (content.length === 0) return { ...base, shape: "empty-blocks", blocks: 0, text: "" };
  if (text === "" && images === 0) return { ...base, shape: "empty-text", blocks: content.length, text: "" };
  return { ...base, shape: "text", blocks: content.length, text };
}

// One zero-duration span is one record: its start is the transition's time, its attributes the facts, its links the spans
// the transition happened under. A record that fails is no reason to spoil the commit it observed.
function settle(telemetry: TelemetryContext, name: string, attributes: SpanAttributes, carriers: readonly (TelemetryCarrier | undefined)[] = []): void {
  const propagation = telemetry.propagation;
  const links = propagation === undefined ? [] : carriers.flatMap((carrier) => (carrier === undefined ? [] : [{ context: propagation.extract(carrier) }]));
  void telemetry.startSpan({ name, attributes, ...(links.length === 0 ? {} : { links }) }, () => {}).catch(() => undefined);
}

interface TrackedTask {
  readonly kind: string;
  readonly ticketId?: string;
  readonly status: string;
  readonly lane: ConversationId | null;
}

interface IdleInterval {
  readonly reason: string;
  readonly counts: SpanAttributes;
  readonly from: number;
}

/**
 * Watch Durable's commits and record the transitions the gaps were about: submission admission and placement (queue wait),
 * tool result shape, run lifecycle, provider retries and Ticket idle reasons. `advance` is synchronous and never throws.
 */
export function observeHarness(harness: Harness, telemetry: TelemetryContext, profile: ObservationProfile, now: () => number): Observations {
  const admissions = new Map<string, { readonly whenBusy: string; readonly trigger?: string }>();
  const queued = new Map<number, { readonly at: number }>();
  const traces = new Map<number, TelemetryCarrier>();
  const tasks = new Map<number, TrackedTask>();
  // The Ticket task of the period each Ticket is on. A retry makes a new period while the failed one stays recorded as
  // terminal, so the newest task is the one whose status says whether the Ticket has a run going.
  const periods = new Map<string, number>();
  const lanes = new Map<ConversationId, string>();
  const live = new Map<ConversationId, JsonObject>();
  const ticketStates = new Map<string, JsonObject>();
  const jobTicket = new Map<string, string>();
  const runningJobs = new Set<string>();
  const idle = new Map<string, IdleInterval>();
  const retried = new Set<string>();

  const content = (attributes: SpanAttributes, text: string | undefined): SpanAttributes => {
    if (text === undefined) return attributes;
    return { ...attributes, "text.len": text.length, ...(profile === "dev" ? { "text.sample": text.slice(0, SAMPLE_CHARS) } : {}) };
  };

  function jobsOf(ticketId: string): number {
    let count = 0;
    for (const jobId of runningJobs) if (jobTicket.get(jobId) === ticketId) count += 1;
    return count;
  }

  // Why a Ticket with no run going is not working: a person's answer it waits on, a background shell of its own, a
  // delivery recorded for it that no Executor took yet, or nothing at all (it waits for the next Report or message).
  function idleOf(ticketId: string, state: JsonObject | undefined): { reason: string; counts: SpanAttributes } {
    const attention = isObject(state?.attention) ? state.attention : undefined;
    const blocked = Array.isArray(attention?.open) ? attention.open.filter((question) => isObject(question) && question.blocking === true).length : 0;
    if (blocked > 0) return { reason: "person", counts: { questions: blocked } };
    const jobs = jobsOf(ticketId);
    if (jobs > 0) return { reason: "job", counts: { jobs } };
    const deliveries = Array.isArray(state?.deliveries)
      ? state.deliveries.filter((entry) => isObject(entry) && entry.cancelled !== true && entry.submissionId === undefined).length
      : 0;
    if (deliveries > 0) return { reason: "queue", counts: { deliveries } };
    return { reason: "waiting", counts: {} };
  }

  // A Ticket is idle while its period is alive and its Executor conversation has no run going: the time between a run's end
  // and the next wake. A reason change closes the interval that just ended, so a duration is measured, never sampled.
  function trackIdle(ticketId: string, busy: boolean, at: number): void {
    const previous = idle.get(ticketId);
    if (busy) {
      idle.delete(ticketId);
      if (previous !== undefined) settle(telemetry, TICKET_IDLE_RECORD, { ticket: ticketId, reason: previous.reason, ...previous.counts, "idle.ms": at - previous.from, from: previous.from });
      return;
    }
    const next = idleOf(ticketId, ticketStates.get(ticketId));
    if (previous === undefined) {
      idle.set(ticketId, { reason: next.reason, counts: next.counts, from: at });
      return;
    }
    if (previous.reason === next.reason) {
      // Same reason, new evidence (a second question, one fewer delivery): keep the start, refresh the counts.
      idle.set(ticketId, { ...previous, counts: next.counts });
      return;
    }
    settle(telemetry, TICKET_IDLE_RECORD, { ticket: ticketId, reason: previous.reason, ...previous.counts, "idle.ms": at - previous.from, from: previous.from });
    idle.set(ticketId, { reason: next.reason, counts: next.counts, from: at });
  }

  function submissionRecord(record: SubmissionRecord, at: number, placedBy: ReadonlyMap<number, number>): void {
    const admitted = record.requestId === undefined ? undefined : admissions.get(record.requestId);
    const attributes: SpanAttributes = {
      submission: record.id as number,
      conversation: record.conversationId as number,
      type: record.type,
      stage: record.status,
      ...(record.requestId === undefined ? {} : { request: record.requestId }),
      ...(admitted === undefined ? {} : { whenBusy: admitted.whenBusy, ...(admitted.trigger === undefined ? {} : { trigger: admitted.trigger }) }),
    };
    const trace = (record as unknown as { trace?: TelemetryCarrier }).trace;
    if (record.status === "queued") {
      queued.set(record.id as number, { at });
      settle(telemetry, SUBMISSION_RECORD, attributes, [trace]);
      return;
    }
    const waiting = queued.get(record.id as number);
    if (record.status === "placed") {
      // `wait.ms` is the queue wait: from admission to the boundary that placed the entry. A submission placed as it
      // was admitted has nothing to measure. A `done` or `unanswered` record carries none: its time from admission is
      // the run that answered it, not a wait, and a reader summing `wait.ms` must not count a run's length as queue.
      if (waiting !== undefined) attributes["wait.ms"] = at - waiting.at;
      attributes.entry = record.entry as number;
      // Where it was placed: the run that took it and whether that run was already going. A run's first entry is the
      // entry its starting boundary placed, so a message that is its own run's first entry started a new run, while one
      // placed into a run whose first entry is older joined the run that was going.
      const run = live.get(record.conversationId as ConversationId) as { readonly run?: { readonly taskId?: unknown; readonly first?: unknown } } | undefined;
      const took = numberOf(run?.run?.taskId) ?? placedBy.get(record.entry as number);
      if (took !== undefined) attributes.run = took;
      const first = numberOf(run?.run?.first);
      if (first !== undefined) attributes.joined = first !== (record.entry as number);
      settle(telemetry, SUBMISSION_RECORD, attributes, [trace]);
      return;
    }
    if (record.type === "write" && record.status === "done") {
      // A passive write places as `done`: its placement is the entry it appended.
      const by = placedBy.get(record.entry as number);
      settle(telemetry, SUBMISSION_RECORD, { ...attributes, stage: "placed", entry: record.entry as number, ...(by === undefined ? {} : { run: by }), ...(waiting === undefined ? {} : { "wait.ms": at - waiting.at }) }, [trace]);
      return;
    }
    if (record.status === "done") {
      attributes.answer = record.answer as number;
      settle(telemetry, SUBMISSION_RECORD, attributes, [trace]);
      return;
    }
    if (record.status === "unanswered") attributes.reason = record.reason;
    settle(telemetry, SUBMISSION_RECORD, attributes, [trace]);
  }

  function toolResultRecord(entry: EntryRecord): void {
    const shape = toolResultShape(entry);
    const by = entry.byTaskId as number | undefined;
    const attributes: SpanAttributes = {
      entry: entry.id as number,
      conversation: entry.conversationId as number,
      shape: shape.shape,
      blocks: shape.blocks,
      is_error: shape.isError,
      ...(shape.toolName === undefined ? {} : { "tool.name": shape.toolName }),
      ...(shape.callId === undefined ? {} : { "tool.call": shape.callId }),
      ...(by === undefined ? {} : { task: by }),
    };
    settle(telemetry, TOOL_RESULT_RECORD, content(attributes, shape.text), [by === undefined ? undefined : traces.get(by)]);
  }

  function runRecord(task: TaskRecord<JsonObject, JsonObject, JsonObject>): void {
    if (task.kind !== "pi.generation" && task.kind !== "pi.tool") return;
    const state = task.state as { status: string; outcome?: { status?: string } };
    const terminal = state.status === "terminal";
    const outcome = terminal ? state.outcome?.status : undefined;
    const tracked = tasks.get(task.id as number);
    const runTicket = tracked?.ticketId ?? lanes.get(task.conversationId as ConversationId);
    settle(
      telemetry,
      RUN_RECORD,
      {
        task: task.id as number,
        kind: task.kind,
        conversation: task.conversationId as number,
        stage: terminal ? "ended" : state.status,
        ...(outcome === undefined ? {} : { outcome }),
        // The Ticket whose conversation the run is in, when it is a Ticket's: a generation task has no Ticket of its own,
        // its conversation's owner does.
        ...(runTicket === undefined ? {} : { ticket: runTicket }),
        restarts: numberOf((task as unknown as { restarts?: unknown }).restarts) ?? 0,
      },
      [traces.get(task.id as number)],
    );
  }

  function retryRecord(conversationId: ConversationId, value: unknown): void {
    if (!isObject(value) || !isObject(value.generation)) return;
    const generation = value.generation;
    const retry = generation.retry;
    if (!isObject(retry)) return;
    const from = numberOf(retry.from);
    const due = numberOf(retry.at);
    const attempt = numberOf(generation.attempt);
    if (from === undefined || due === undefined || attempt === undefined) return;
    const key = `${conversationId}:${attempt}:${from}`;
    if (retried.has(key)) return;
    retried.add(key);
    const ticketId = lanes.get(conversationId);
    const role = ticketId === undefined ? { role: "main" } : { role: "executor", ticket: ticketId };
    settle(
      telemetry,
      PROVIDER_RETRY_RECORD,
      content({ conversation: conversationId as number, attempt, "retry.from": from, "retry.at": due, "retry.ms": due - from, ...role }, stringOf(retry.error)),
    );
    telemetry.metrics?.counter(PROVIDER_RETRIES_METRIC, { description: "Model requests retried after a provider error, by role.", unit: "retry" }).add(1, { role: role.role });
  }

  function publication(publication: CommitPublication, at: number): void {
    const entries: EntryRecord[] = [];
    const placedBy = new Map<number, number>();
    const mentions = new Set<string>();
    // Resolved after the whole first pass: change order inside a publication is unspecified, and a conversation or a
    // document can name a task whose own record comes later in the same commit.
    const owned: { readonly conversationId: ConversationId; readonly taskId?: number }[] = [];
    // Jobs whose record or run state this publication touched: a job starting or ending changes why a Ticket is idle.
    const touchedJobs = new Set<string>();
    const stateDocs: { readonly taskId?: number; readonly value: JsonObject }[] = [];
    // First pass: what the publication says about tasks, conversations and documents, so the records below name the run
    // an entry belongs to and the Ticket a conversation belongs to.
    for (const change of publication.changes) {
      if (change.type === "task") {
        const task = change.value as TaskRecord<JsonObject, JsonObject, JsonObject>;
        const trace = (task as unknown as { trace?: TelemetryCarrier }).trace;
        if (trace !== undefined) traces.set(task.id as number, trace);
        const input = isObject(task.input) ? task.input : undefined;
        const known = tasks.get(task.id as number);
        // A generation or tool task of a Ticket's Executor carries no Ticket of its own: its conversation's owner does.
        const ticketId = task.kind === "pivot.ticket" ? stringOf(input?.ticketId) : (known?.ticketId ?? lanes.get(task.conversationId as ConversationId));
        const checkpoint = isObject(task.state.checkpoint) ? task.state.checkpoint : undefined;
        const lane = numberOf(checkpoint?.lane);
        const tracked: TrackedTask = {
          kind: task.kind,
          ...(ticketId === undefined ? {} : { ticketId }),
          status: (task.state as { status: string }).status,
          lane: lane === undefined ? (known?.lane ?? null) : (lane as ConversationId),
        };
        tasks.set(task.id as number, tracked);
        if (task.kind === "pivot.ticket" && ticketId !== undefined) {
          const current = periods.get(ticketId);
          if (current === undefined || current < (task.id as number)) periods.set(ticketId, task.id as number);
        }
        if (tracked.lane !== null && tracked.ticketId !== undefined) lanes.set(tracked.lane, tracked.ticketId);
        if (tracked.ticketId !== undefined) mentions.add(tracked.ticketId);
        if (task.kind === "pivot.ticket" || task.kind === "pi.generation" || task.kind === "pi.tool") runRecord(task);
      } else if (change.type === "conversation") {
        const record = change.value as { readonly id: ConversationId; readonly owner?: { readonly taskId?: number } };
        owned.push({ conversationId: record.id, ...(record.owner?.taskId === undefined ? {} : { taskId: record.owner.taskId }) });
      } else if (change.type === "entry") {
        const entry = change.value as EntryRecord;
        entries.push(entry);
        if (entry.byTaskId !== undefined) placedBy.set(entry.id as number, entry.byTaskId as number);
      } else if (change.type === "document" && change.kind === "change") {
        const record = change.record as { readonly kind: string; readonly key?: string; readonly scope?: { readonly taskId?: number } };
        if (record.kind === "pi.live" && change.conversationId !== undefined && isObject(change.value)) {
          live.set(change.conversationId, change.value);
          retryRecord(change.conversationId, change.value);
        } else if (record.kind === "pivot.ticket-state" && isObject(change.value)) {
          stateDocs.push({ ...(record.scope?.taskId === undefined ? {} : { taskId: record.scope.taskId }), value: change.value });
        } else if (record.kind === "pivot.job" && record.key !== undefined && isObject(change.value)) {
          const owner = change.value.owner;
          if (isObject(owner) && owner.kind === "ticket" && typeof owner.ticketId === "string") jobTicket.set(record.key, owner.ticketId);
          else jobTicket.delete(record.key);
          touchedJobs.add(record.key);
        } else if (record.kind === "pivot.jobs" && isObject(change.value)) {
          runningJobs.clear();
          for (const id of Array.isArray(change.value.running) ? change.value.running : []) if (typeof id === "string") runningJobs.add(id);
          for (const id of runningJobs) touchedJobs.add(id);
        }
      }
    }
    for (const { conversationId, taskId } of owned) {
      const ticketId = taskId === undefined ? undefined : tasks.get(taskId)?.ticketId;
      if (ticketId === undefined) continue;
      lanes.set(conversationId, ticketId);
      mentions.add(ticketId);
    }
    for (const { taskId, value } of stateDocs) {
      const ticketId = taskId === undefined ? undefined : tasks.get(taskId)?.ticketId;
      if (ticketId === undefined) continue;
      ticketStates.set(ticketId, value);
      mentions.add(ticketId);
    }
    for (const jobId of touchedJobs) {
      const ticketId = jobTicket.get(jobId);
      if (ticketId !== undefined) mentions.add(ticketId);
    }

    // Second pass: the records.
    for (const change of publication.changes) {
      if (change.type === "submission") submissionRecord(change.value as SubmissionRecord, at, placedBy);
    }
    for (const entry of entries) if (entry.kind === "pi.tool-result") toolResultRecord(entry);

    // Third pass: every Ticket this commit touched gets its idle interval settled.
    for (const ticketId of mentions) {
      const period = periods.get(ticketId);
      const ticketTask = period === undefined ? undefined : tasks.get(period);
      if (ticketTask === undefined) continue;
      const run = ticketTask.lane === null ? undefined : (live.get(ticketTask.lane) as { run?: unknown } | undefined)?.run;
      trackIdle(ticketId, ticketTask.status === "terminal" || run !== undefined, at);
    }
  }

  const observation = harness.observeCommits({
    advance(commit) {
      try {
        publication(commit, now());
      } catch {
        // A record that fails is no reason to spoil the commit it observed.
      }
    },
    end() {},
  });

  return {
    profile,
    content,
    admitted(request, facts) {
      admissions.set(request, facts);
    },
    detach() {
      observation.detach();
    },
  };
}
