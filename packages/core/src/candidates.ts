import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import type { ChannelAPI, Trigger, TriggerAPI } from "@pivot/extension-api";
import type { QuestionView, TicketStatus } from "./api.ts";
import { statusOf } from "./attention.ts";
import { questionViews } from "./questions.ts";
import { TicketStateDoc } from "./docs.ts";
import { CARD_TEXT_MAX, MAX_CANDIDATE_CARDS } from "./messages.ts";
import { shortTitle, shownIn } from "./ticket-names.ts";
import { endedOf, findTicketIn, inputOf, resultOf, stageOf, type TicketRecord } from "./ticket-lookup.ts";

type Via = "start-thread" | "attached-thread" | "reference";
type CandidateStage = "open" | "completed" | "dropped" | "stopped" | "faulted" | "failed";
type DeliveryHint = "continue" | "resume" | "refused";

export interface Candidate {
  readonly ticketId: string;
  // What Main and the person read: `<slug>-<ticketId>` (slug.ts). The card's id is passed straight back to `deliver`.
  readonly displayId: string;
  readonly vias: readonly Via[];
  readonly stage: CandidateStage;
  readonly title: string;
  // The brief's first line, so Main can tell a correction of this deliverable from new work on the same topic.
  readonly goal?: string;
  readonly model?: { readonly provider: string; readonly modelId: string };
  readonly thinkingLevel?: ModelThinkingLevel;
  readonly latest?: string;
  readonly delivery: DeliveryHint;
  readonly status: TicketStatus;
  // The open questions, oldest first; empty for an ended Ticket.
  readonly questions: readonly QuestionView[];
  // Newest Subscription that linked the Ticket, for ordering.
  readonly at: number;
}

export interface Found {
  readonly ticketId: string;
  readonly via: Via;
  readonly at: number;
}

const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > CARD_TEXT_MAX ? `${flat.slice(0, CARD_TEXT_MAX - 3)}...` : flat;
};

// A brief opened with a `Goal:` label says so again on a line that is already named goal; anything else stays as written.
const goalOf = (brief: string): string | undefined => {
  const line = brief
    .split("\n")
    .find((text) => text.trim() !== "")
    ?.replace(/^goal:\s*/iu, "")
    .trim();
  return line === undefined || line === "" ? undefined : oneLine(line);
};

// A throwing extension means "no references": the Trigger must still be delivered.
export function referencesOf(trigger: TriggerAPI | undefined, incoming: Trigger): string[] {
  try {
    const own = new Set<string>(incoming.threadKeys);
    const found = (trigger?.references?.(incoming) ?? []).filter((key) => typeof key === "string" && key !== "" && !own.has(key));
    return [...new Set<string>(found)];
  } catch {
    return [];
  }
}

// An extension without the hook says every Thread is a conversation; one that throws cannot vouch for it.
export function attachableOf(channel: ChannelAPI | undefined, key: string): boolean {
  try {
    return channel?.attachable?.(key as never) !== false;
  } catch {
    return false;
  }
}

async function cardOf(tx: Tx, record: TicketRecord, linked: { vias: Via[]; at: number }): Promise<Candidate> {
  const input = inputOf(record);
  const goal = goalOf(input.brief);
  const card = {
    ...(goal === undefined ? {} : { goal }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.thinkingLevel === undefined ? {} : { thinkingLevel: input.thinkingLevel }),
    ticketId: input.ticketId,
    displayId: await shownIn(tx, input.ticketId),
    vias: linked.vias,
    title: shortTitle(input.title, input.brief),
    at: linked.at,
  };
  const ended = endedOf(record);
  if (ended === undefined) {
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    const latest = state.latestReport === null ? {} : { latest: `${state.latestReport.state}: ${oneLine(state.latestReport.text)}` };
    return {
      ...card,
      ...latest,
      stage: stageOf(record, state.result),
      delivery: state.result === null ? "continue" : "resume",
      status: statusOf(undefined, state),
      questions: state.result === null ? questionViews(state) : [],
    };
  }
  if (ended === "stopped") return { ...card, stage: "stopped", delivery: "refused", status: "stopped", questions: [] };
  const result = resultOf(record);
  return {
    ...card,
    ...(result === undefined ? {} : { latest: `${result.state}: ${oneLine(result.text)}` }),
    stage: ended,
    delivery: "resume",
    status: ended,
    questions: [],
  };
}

// The Tickets behind the found Subscriptions, in discovery order, one entry each. Table reads only apart from the open
// periods' documents, so it belongs in the read phase of a commit.
export async function candidatesIn(tx: Tx, found: readonly Found[]): Promise<Candidate[]> {
  const linked = new Map<string, { vias: Via[]; at: number }>();
  for (const { ticketId, via, at } of found) {
    const entry = linked.get(ticketId) ?? { vias: [], at: 0 };
    if (!entry.vias.includes(via)) entry.vias.push(via);
    entry.at = Math.max(entry.at, at);
    linked.set(ticketId, entry);
  }
  if (linked.size === 0) return [];

  const candidates: Candidate[] = [];
  // Only the Tickets a Trigger named: each is resolved through its own record, so a Candidate card costs one document
  // read and one task read rather than a scan of every task the store holds.
  for (const [ticketId, entry] of linked) {
    const record: TicketRecord | undefined = await findTicketIn(tx, ticketId);
    if (record) candidates.push(await cardOf(tx, record, entry));
  }
  return candidates;
}

// The fixed block of the relay text (section 2.2 of the S4 contract); scripted Mains and the evaluation harness parse it.
export function candidateLines(candidates: readonly Candidate[], options: { readonly canAttach: boolean }): string[] {
  if (candidates.length === 0) return [];
  const ordered = [...candidates].sort((a, b) => Number(b.stage === "open") - Number(a.stage === "open") || b.at - a.at);
  const lines = ["candidate tickets (found by the router; nothing is connected automatically):"];
  for (const card of ordered.slice(0, MAX_CANDIDATE_CARDS)) {
    lines.push(`- ticket ${card.displayId} (${card.stage}) "${card.title}"`);
    if (card.goal !== undefined) lines.push(`  goal: ${card.goal}`);
    lines.push(`  via: ${card.vias.join(", ")}`);
    if (card.model !== undefined) lines.push(`  model: ${card.model.provider}/${card.model.modelId}`);
    if (card.thinkingLevel !== undefined) lines.push(`  thinking: ${card.thinkingLevel}`);
    if (card.latest !== undefined) lines.push(`  latest: ${card.latest}`);
    lines.push(`  delivery: ${card.delivery}`);
    if (card.vias.includes("reference")) lines.push(`  attach: ${options.canAttach ? "possible" : "not-possible"}`);
    if (card.stage === "open" && (card.status === "attention" || card.status === "blocked" || card.status === "idle")) {
      lines.push(`  status: ${card.status}`);
      for (const question of card.questions) {
        lines.push(`  question: ${question.id} (${question.blocking ? "blocking" : "non-blocking"}): ${oneLine(question.text)}`);
      }
    }
  }
  const rest = ordered.slice(MAX_CANDIDATE_CARDS);
  if (rest.length > 0) lines.push(`+${rest.length} more candidate tickets: ${rest.map((card) => card.displayId).join(", ")}`);
  return lines;
}
