import { LiveDoc, type LiveState, type TaskId } from "@earendil-works/pi-durable";
import { threadKey as makeThreadKey } from "@pivot/extension-api";
import type { Disposition, HealthBoardEntry, ReadQuery, ReadResult, TicketView } from "./api.ts";
import { readAgentSettings } from "./agent-settings.ts";
import { questionViews, statusOf } from "./attention.ts";
import { validConversationRef } from "./conversations.ts";
import { CTX } from "./ctx.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, TicketStateDoc, TicketThreadsDoc, TriggerDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf, triggerKeyOf } from "./ids.ts";
import { titleOf } from "./messages.ts";
import { displayIdOf, slugOfTicket } from "./slug.ts";
import { toReceipt } from "./outbox.ts";
import { toDisposition } from "./receive.ts";
import type { ReadRuntime, Runtime } from "./runtime-context.ts";
import { searchTickets } from "./search.ts";
import { endedOf, findTicketIn, inputOf, isEnded, resultOf, scanTickets, stageOf, type TicketRecord } from "./ticket-lookup.ts";
import { clip } from "./view-text.ts";

const HEALTH_DETAIL_MAX = 160;

export async function ticketView(rt: ReadRuntime, record: TicketRecord): Promise<TicketView> {
  const input = inputOf(record);
  const attached = await rt.harness.snapshot(TicketThreadsDoc, input.ticketId, CTX);
  const startedAt = (await rt.harness.snapshot(TriggerDoc, triggerKeyOf(input.source, input.triggerId), CTX))?.receivedAt ?? 0;
  const resumedAt = input.resume ? ((await rt.harness.snapshot(TriggerDoc, triggerKeyOf(input.resume.source, input.resume.triggerId), CTX))?.receivedAt ?? 0) : 0;
  const known = [startedAt, resumedAt, ...(attached?.threads.map((thread) => thread.at) ?? [])];
  const base = {
    ticketId: input.ticketId,
    displayId: displayIdOf(input.ticketId, slugOfTicket(input)),
    start: { source: { ...input.source }, triggerId: input.triggerId, index: input.index },
    startThread: makeThreadKey(input.startThread),
    threads: attached && attached.threads.length > 0 ? attached.threads.map((thread) => makeThreadKey(thread.threadKey)) : [makeThreadKey(input.startThread)],
    brief: input.brief,
    title: titleOf(input.brief),
    startedAt,
  };

  const state = record.state;
  if (state.status === "terminal" || state.status === "completing") {
    const result = resultOf(record);
    const status = statusOf(endedOf(record), null);
    if (result === undefined) return { ...base, updatedAt: Math.max(...known), stage: stageOf(record, null), status, questions: [], assignments: input.base };
    const evidence = result.evidence === null ? {} : { evidence: result.evidence };
    return {
      ...base,
      updatedAt: Math.max(...known, result.endedAt),
      stage: stageOf(record, null),
      status,
      questions: [],
      assignments: input.base + result.assignments,
      latestReport: { ticketId: input.ticketId, state: result.state, text: result.text, ...evidence, receivedAt: result.endedAt },
      outcome: { state: result.state, text: result.text, ...evidence, endedAt: result.endedAt },
    };
  }

  const doc = await rt.harness.snapshot(TicketStateDoc, record.id as TaskId, CTX);
  const latest = doc?.latestReport;
  const result = doc?.result;
  const activity = [
    ...known,
    ...(latest ? [latest.receivedAt] : []),
    ...(result ? [result.at] : []),
    ...(doc?.deliveries ?? []).map((entry) => entry.at),
    ...(doc?.attention?.open ?? []).map((question) => question.askedAt),
  ];
  return {
    ...base,
    updatedAt: Math.max(...activity),
    stage: stageOf(record, result ?? null),
    status: statusOf(undefined, doc),
    questions: result ? [] : questionViews(doc),
    assignments: input.base + (doc?.assignments ?? 0),
    ...(latest
      ? {
          latestReport: {
            ticketId: input.ticketId,
            state: latest.state as TicketView["latestReport"] extends infer R ? (R extends { state: infer S } ? S : never) : never,
            text: latest.text,
            ...(latest.evidence === null ? {} : { evidence: latest.evidence }),
            receivedAt: latest.receivedAt,
          },
        }
      : {}),
    ...(result
      ? { outcome: { state: result.state ?? ("ready" as const), text: result.text, ...(result.evidence === null ? {} : { evidence: result.evidence }), endedAt: result.at } }
      : {}),
  };
}

export function mainCompactionEntry(live: Readonly<LiveState> | undefined, now: number): HealthBoardEntry {
  const failure = live?.compactionFailure;
  if (failure === undefined) return { key: "core/main-compaction", status: "ok", detail: "no compaction failure", updatedAt: now };
  return {
    key: "core/main-compaction",
    status: "degraded",
    detail: clip(`compaction (${failure.trigger}) failed: ${failure.error}`, HEALTH_DETAIL_MAX),
    updatedAt: now,
  };
}

// One entry per Executor that open Tickets are stored on but that is not available now: those Tickets wait for it.
async function waitingExecutors(rt: Runtime): Promise<readonly HealthBoardEntry[]> {
  const records = await rt.harness.commit((tx) => scanTickets(tx), CTX);
  const waiting = new Map<string, string[]>();
  for (const record of records) {
    if (isEnded(record)) continue;
    const input = inputOf(record);
    if (rt.executors.of(input)) continue;
    const id = rt.executors.idOf(input);
    waiting.set(id, [...(waiting.get(id) ?? []), input.ticketId]);
  }
  return [...waiting].map(([id, tickets]) => ({
    key: `core/executor:${id}`,
    status: "down" as const,
    detail: clip(`Executor "${id}" is not available; ${tickets.length} open Ticket(s) wait for it: ${tickets.join(", ")}`, HEALTH_DETAIL_MAX),
    updatedAt: rt.now(),
  }));
}

// Answers the core recorded and no Channel ever accepted: one entry each, so Main's `read_health` shows Main an answer it
// believes it sent, with the Thread, the size and the Channel's last error, and Main can send it again in pieces.
async function undeliveredAnswers(rt: Runtime): Promise<readonly HealthBoardEntry[]> {
  const outbox = await rt.harness.snapshot(OutboxDoc, CTX);
  const entries: HealthBoardEntry[] = [];
  for (const messageId of outbox?.failed ?? []) {
    const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (!receipt || receipt.status !== "failed") continue;
    entries.push({
      key: `core/answer-not-delivered:${messageId}`,
      status: "degraded",
      detail: clip(
        `answer not delivered: thread ${receipt.threadKey}, ${receipt.text.length} chars, last error ${receipt.lastError ?? "not recorded"}`,
        HEALTH_DETAIL_MAX,
      ),
      updatedAt: receipt.updatedAt,
    });
  }
  return entries;
}

async function healthBoard(rt: Runtime): Promise<readonly HealthBoardEntry[]> {
  const parts: [string, readonly HealthBoardEntry[]][] = [];
  for (const [name, entry] of rt.extensionTable()) {
    parts.push([name, (entry.value.health?.() ?? []).map((health) => ({ ...health, key: `${name}/${health.key}` }))]);
  }
  const live = await rt.harness.snapshot(LiveDoc, rt.root.id, CTX);
  parts.push(["core", [mainCompactionEntry(live, rt.now()), ...(await undeliveredAnswers(rt)), ...(await waitingExecutors(rt))]]);
  return parts.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).flatMap(([, entries]) => entries);
}

export async function read<Q extends ReadQuery>(rt: Runtime, query: Q): Promise<ReadResult<Q>> {
  const answer = await readAny(rt, query);
  return answer as ReadResult<Q>;
}

async function readAny(rt: Runtime, query: ReadQuery): Promise<unknown> {
  switch (query.kind) {
    case "ticket": {
      const record = await rt.harness.commit((tx) => findTicketIn(tx, query.ticketId), CTX);
      return record ? ticketView(rt, record) : undefined;
    }
    case "open-tickets": {
      const records = await rt.harness.commit((tx) => scanTickets(tx), CTX);
      const views = await Promise.all(records.filter((record) => !isEnded(record)).map((record) => ticketView(rt, record)));
      return views.filter((view) => view.stage === "open");
    }
    case "disposition": {
      const doc = await rt.harness.snapshot(TriggerDoc, triggerKeyOf(query.source, query.triggerId), CTX);
      if (!doc || !doc.received || doc.disposition === null) return undefined;
      return toDisposition(doc.disposition) satisfies Disposition;
    }
    case "thread": {
      const doc = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(query.threadKey), CTX);
      if (!doc) return undefined;
      return { threadKey: query.threadKey, tickets: doc.subscriptions.map((subscription) => subscription.ticketId) };
    }
    case "receipt": {
      const doc = await rt.harness.snapshot(ReceiptDoc, query.messageId, CTX);
      return doc ? toReceipt(query.messageId, doc) : undefined;
    }
    case "health":
      return healthBoard(rt);
    case "tickets":
      return searchTickets(rt, query);
    case "agent":
      return readAgentSettings(rt, validConversationRef(query.conversation, "read"));
    default:
      throw new CoreError("invalid_input", "read: unknown query kind");
  }
}
