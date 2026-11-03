import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";
import type { JsonObject } from "@earendil-works/pi-durable";

const CHECKPOINT_AFTER_DELTAS = 8;
const checkpointWhen = (_value: unknown, _ops: unknown, info: { readonly deltasSinceBase: number }): boolean =>
  info.deltasSinceBase >= CHECKPOINT_AFTER_DELTAS;

export type DispositionState =
  | { kind: "filtered" }
  | { kind: "main-session"; candidates: string[]; started: string[] }
  | { kind: "ticket"; ticketId: string };

export type TriggerState = {
  received: boolean;
  source: { plugin: string; instance: string };
  triggerId: string;
  threadKeys: string[];
  author: { id: string; name: string | null };
  text: string;
  receivedAt: number;
  addressed: boolean;
  raw: JsonObject;
  disposition: DispositionState | null;
};

export const TriggerDoc = defineDocFamily<TriggerState, null>({
  kind: "pivot.trigger",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({
    received: false,
    source: { plugin: "", instance: "" },
    triggerId: "",
    threadKeys: [],
    author: { id: "", name: null },
    text: "",
    receivedAt: 0,
    addressed: false,
    raw: {},
    disposition: null,
  }),
  checkpointWhen,
});

export type Subscription = { ticketId: string; kind: "start" | "attached"; at: number };

export type ThreadState = {
  threadKey: string;
  plugin: string;
  subscriptions: Subscription[];
  lastTriggerId: string;
};

export const ThreadDoc = defineDocFamily<ThreadState, null>({
  kind: "pivot.thread",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ threadKey: "", plugin: "", subscriptions: [], lastTriggerId: "" }),
  checkpointWhen,
});

export type ReceiptState = {
  threadKey: string;
  text: string;
  status: "pending" | "sent" | "gone";
  attempts: number;
  updatedAt: number;
};

export const ReceiptDoc = defineDocFamily<ReceiptState, null>({
  kind: "pivot.receipt",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ threadKey: "", text: "", status: "pending", attempts: 0, updatedAt: 0 }),
  checkpointWhen,
});

export type StoredReport = { state: string; text: string; evidence: string | null; receivedAt: number };

export type TicketStateValue = {
  latestReport: StoredReport | null;
  reportSeq: number;
  result: { text: string; evidence: string | null; at: number } | null;
  assignments: number;
  attention: null;
};

export const TicketStateDoc = defineDoc<TicketStateValue>({
  kind: "pivot.ticket-state",
  version: 1,
  scope: "task",
  initial: () => ({ latestReport: null, reportSeq: 0, result: null, assignments: 0, attention: null }),
  checkpointWhen: () => false,
});
