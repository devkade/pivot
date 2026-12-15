import { LiveDoc, type LiveState } from "@earendil-works/pi-durable";
import type { Disposition, HealthBoardEntry, ReadQuery, ReadResult } from "./api.ts";
import { readAgentSettings } from "./agent-settings.ts";
import { validConversationRef } from "./conversations.ts";
import { CTX } from "./ctx.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, TriggerDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf, triggerKeyOf } from "./ids.ts";
import { toReceipt } from "./outbox.ts";
import { toDisposition } from "./receive.ts";
import type { Runtime } from "./runtime-context.ts";
import { readInbox } from "./inbox.ts";
import { waitingQuestions } from "./main-questions.ts";
import { readDecisions } from "./decisions.ts";
import { searchTickets } from "./search.ts";
import { readCompaction } from "./manual-compaction.ts";
import { allTicketsRead, inputOf, isEnded, ticketPairRead } from "./ticket-lookup.ts";
import { activityField } from "./ticket-activity.ts";
import { ticketView } from "./ticket-view.ts";
import { clip } from "./view-text.ts";

const HEALTH_DETAIL_MAX = 160;
// Worse statuses rank higher, so two reports for one part key keep the one a person must act on.
const HEALTH_RANK = { ok: 0, degraded: 1, down: 2 } as const;

export function mainCompactionEntry(live: Readonly<LiveState> | undefined, now: number): HealthBoardEntry {
  const failure = live?.compactionFailure;
  // A running compaction does not change the status; the detail says so, so a person watching one sees it on the board.
  const running = live?.compactions?.map((status) => `${status.trigger} compaction running (attempt ${status.attempt})`).join("; ");
  if (failure === undefined) return { key: "core/main-compaction", status: "ok", detail: running || "no compaction failure", updatedAt: now };
  return {
    key: "core/main-compaction",
    status: "degraded",
    detail: clip(`compaction (${failure.trigger}) failed: ${failure.error}${running ? `; ${running}` : ""}`, HEALTH_DETAIL_MAX),
    updatedAt: now,
  };
}

// One entry per Executor that open Tickets are stored on but that is not available now: those Tickets wait for it.
async function waitingExecutors(rt: Runtime): Promise<readonly HealthBoardEntry[]> {
  const snapshots = await allTicketsRead(rt.harness);
  const waiting = new Map<string, string[]>();
  for (const { record } of snapshots) {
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
    if (receipt?.status !== "failed") continue;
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

// The board lists one row per part, so a key reported twice keeps one entry: the worse status wins, with the detail of
// the report that says why. A surface built from a TriggerAPI and a ChannelAPI reports its parts through both halves
// (compose.ts hands it both), which is where one part can arrive twice.
async function healthBoard(rt: Runtime): Promise<readonly HealthBoardEntry[]> {
  const parts: [string, readonly HealthBoardEntry[]][] = [];
  for (const [name, entry] of rt.extensionTable()) {
    parts.push([name, (entry.value.health?.() ?? []).map((health) => ({ ...health, key: `${name}/${health.key}` }))]);
  }
  const live = await rt.harness.snapshot(LiveDoc, rt.root.id, CTX);
  parts.push(["core", [mainCompactionEntry(live, rt.now()), ...(await undeliveredAnswers(rt)), ...(await waitingExecutors(rt))]]);
  const board = new Map<string, HealthBoardEntry>();
  for (const [, entries] of parts.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (const entry of entries) {
      const seen = board.get(entry.key);
      board.set(entry.key, seen === undefined || HEALTH_RANK[entry.status] > HEALTH_RANK[seen.status] ? entry : seen);
    }
  }
  return [...board.values()];
}

export async function read<Q extends ReadQuery>(rt: Runtime, query: Q): Promise<ReadResult<Q>> {
  const answer = await readAny(rt, query);
  return answer as ReadResult<Q>;
}

async function readAny(rt: Runtime, query: ReadQuery): Promise<unknown> {
  switch (query.kind) {
    case "ticket": {
      const snapshot = await ticketPairRead(rt.harness, query.ticketId);
      if (snapshot === undefined) return undefined;
      const view = await ticketView(rt, snapshot.record, snapshot.generations);
      return query.activity === true ? { ...view, ...(await activityField(rt, snapshot.record)) } : view;
    }
    case "open-tickets": {
      const snapshots = await allTicketsRead(rt.harness);
      const views = await Promise.all(snapshots.filter(({ record }) => !isEnded(record)).map(async ({ record, generations }) => {
        const view = await ticketView(rt, record, generations);
        return query.activity === true ? { ...view, ...(await activityField(rt, record)) } : view;
      }));
      return views.filter((view) => view.stage === "open");
    }
    case "disposition": {
      const doc = await rt.harness.snapshot(TriggerDoc, triggerKeyOf(query.source, query.triggerId), CTX);
      if (!doc?.received || doc.disposition === null) return undefined;
      return toDisposition(doc.disposition) satisfies Disposition;
    }
    case "thread":
      return readThread(rt, query.threadKey);
    case "receipt": {
      const doc = await rt.harness.snapshot(ReceiptDoc, query.messageId, CTX);
      return doc ? toReceipt(query.messageId, doc) : undefined;
    }
    case "health":
      return healthBoard(rt);
    case "tickets":
      return searchTickets(rt, query);
    case "inbox":
      return readInbox(rt);
    case "waiting":
      return waitingQuestions(rt);
    case "decisions":
      return readDecisions(rt);
    case "agent":
      return readAgentSettings(rt, validConversationRef(query.conversation, "read"));
    case "compaction":
      return readCompaction(rt, validConversationRef(query.conversation, "read"));
    default:
      throw new CoreError("invalid_input", "read: unknown query kind");
  }
}

async function readThread(rt: Runtime, threadKey: string) {
  const doc = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(threadKey), CTX);
  if (!doc) return undefined;
  return {
    threadKey,
    tickets: doc.subscriptions.map((subscription) => subscription.ticketId),
    lastMessageAt: doc.lastMessageAt ?? 0,
    ...(doc.lastMessageOrder === undefined ? {} : { lastMessageOrder: doc.lastMessageOrder }),
  };
}
