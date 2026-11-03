import type { TaskId } from "@earendil-works/pi-durable";
import { threadKey as makeThreadKey } from "@pivot/plugin-sdk";
import type { Disposition, HealthBoardEntry, ReadQuery, ReadResult, TicketView } from "./api.ts";
import { CTX } from "./ctx.ts";
import { ReceiptDoc, ThreadDoc, TicketStateDoc, TriggerDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf, triggerKeyOf } from "./ids.ts";
import { toReceipt } from "./outbox.ts";
import { toDisposition } from "./receive.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, inputOf, isEnded, scanTickets, stageOf, type TicketRecord } from "./ticket-lookup.ts";
import type { TicketResult } from "./ticket-types.ts";

async function ticketView(rt: Runtime, record: TicketRecord): Promise<TicketView> {
  const input = inputOf(record);
  const base = {
    ticketId: input.ticketId,
    start: { source: { ...input.source }, triggerId: input.triggerId, index: input.index },
    startThread: makeThreadKey(input.startThread),
    threads: [makeThreadKey(input.startThread)],
    brief: input.brief,
  };

  const state = record.state;
  if (state.status === "terminal" || state.status === "completing") {
    if (state.outcome.status !== "completed") {
      return { ...base, stage: stageOf(record, false), assignments: 0 };
    }
    const result = state.outcome.result as unknown as TicketResult;
    const evidence = result.evidence === null ? {} : { evidence: result.evidence };
    return {
      ...base,
      stage: "completed",
      assignments: result.assignments,
      latestReport: { ticketId: input.ticketId, state: "ready", text: result.text, ...evidence, receivedAt: result.endedAt },
      outcome: { state: "ready", text: result.text, ...evidence, endedAt: result.endedAt },
    };
  }

  const doc = await rt.harness.snapshot(TicketStateDoc, record.id as TaskId, CTX);
  const latest = doc?.latestReport;
  const result = doc?.result;
  return {
    ...base,
    stage: stageOf(record, result !== null && result !== undefined),
    assignments: doc?.assignments ?? 0,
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
      ? { outcome: { state: "ready" as const, text: result.text, ...(result.evidence === null ? {} : { evidence: result.evidence }), endedAt: result.at } }
      : {}),
  };
}

function healthBoard(rt: Runtime): readonly HealthBoardEntry[] {
  const board: HealthBoardEntry[] = [];
  for (const [name, entry] of [...rt.pluginTable()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (const health of entry.value.health?.() ?? []) board.push({ ...health, key: `${name}/${health.key}` });
  }
  return board;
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
    default:
      throw new CoreError("invalid_input", "read: unknown query kind");
  }
}
