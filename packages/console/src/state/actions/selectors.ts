// What the actions and the parts read out of the state: a view's entries, its Ticket, where its composer sends.

import { destination, type Destination } from "./destination.ts";
import { isResult, reportEntryOf } from "../inbox.ts";
import { MAIN, openTickets, type State, viewKey } from "../store.ts";
import type { Agent, CatalogueItem, ConversationState, Entry, InboxReportRef, StreamingAnswer, Ticket, TicketDetail, View } from "../types.ts";

export const roleOfView = (view: View): "main" | "executor" => (view.kind === "main" ? "main" : "executor");

export function sortedEntries(conversation: ConversationState): Entry[] {
  const entries = [...conversation.entries.values()].map((entry) => {
    const at = entry.report?.receivedAt ?? entry.at;
    return at === entry.at ? entry : { ...entry, at };
  });
  entries.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id, undefined, { numeric: true }));

  // Sequence is local to a Ticket. Comparing by sequence for some pairs and id for others would be non-transitive.
  // Reorder only the slots of that Ticket's tied Reports, leaving intervening messages in place.
  const ties = new Map<string, { index: number; seq: number; entry: Entry }[]>();
  entries.forEach((entry, index) => {
    const { at, report } = entry;
    if (report?.ticketId === undefined || report.seq === undefined) return;
    if (entries[index - 1]?.at !== at && entries[index + 1]?.at !== at) return;
    const key = `${at}:${report.ticketId}`;
    const group = ties.get(key) ?? [];
    group.push({ index, seq: report.seq, entry });
    ties.set(key, group);
  });
  for (const group of ties.values()) {
    const indices = group.map(({ index }) => index);
    group.sort((a, b) => a.seq - b.seq);
    group.forEach(({ entry }, i) => { entries[indices[i] as number] = entry; });
  }
  return entries;
}

export function conversationIn(state: State, view: View): ConversationState {
  const key = viewKey(view);
  let conversation = state.conversations.get(key);
  if (!conversation) {
    conversation = { entries: new Map(), oldest: undefined, exhausted: false, loaded: false, error: undefined };
    state.conversations.set(key, conversation);
  }
  return conversation;
}

/**
 * The entries a view shows, oldest first. All mixes every open Ticket's conversation, each entry tagged with its Ticket;
 * it leaves Main's out, because Main's conversation has one place and All is not it.
 */
export function entriesOfView(state: State, view: View): Entry[] {
  // Report and attachment documents do not draw a conversation.
  if (view.kind === "jobs" || view.kind === "new" || view.kind === "report" || view.kind === "document") return [];
  if (view.kind !== "all") return sortedEntries(conversationIn(state, view));
  return openTickets(state.tickets)
    .flatMap((ticket) => sortedEntries(conversationIn(state, { kind: "ticket", id: ticket.ticketId })).map((entry): Entry => ({ ...entry, tag: ticket.displayId ?? "Ticket", role: "executor" })))
    .sort((a, b) => a.at - b.at);
}

/** The answer each conversation of a view is writing now; All tags each with its Ticket, oldest first. */
export function partialsOfView(state: State, view: View): { readonly partial: StreamingAnswer; readonly tag?: string }[] {
  if (view.kind === "jobs" || view.kind === "new" || view.kind === "report" || view.kind === "document") return [];
  if (view.kind !== "all") {
    const partial = state.conversations.get(viewKey(view))?.partial;
    return partial === undefined ? [] : [{ partial }];
  }
  return openTickets(state.tickets)
    .flatMap((ticket) => {
      const partial = state.conversations.get(viewKey({ kind: "ticket", id: ticket.ticketId }))?.partial;
      return partial === undefined ? [] : [{ partial, tag: ticket.displayId ?? "Ticket" }];
    })
    .sort((a, b) => a.partial.since - b.partial.since || (a.tag ?? "").localeCompare(b.tag ?? ""));
}

/** The views whose conversations a view reads: All reads the open Tickets, a Report Main, where the core admitted it, a new tab nothing, and any other view its own. */
export const conversationsOf = (state: State, view: View): View[] =>
  view.kind === "jobs" || view.kind === "new" || view.kind === "document" ? [] : view.kind === "report" ? [MAIN] : view.kind === "all" ? openTickets(state.tickets).map((ticket): View => ({ kind: "ticket", id: ticket.ticketId })) : [view];

/** The Main entry that holds the Report a Report view names, or `undefined` while Main has not been read back to it. */
export const reportEntry = (state: State, view: View & { kind: "report" }): Entry | undefined =>
  reportEntryOf(sortedEntries(conversationIn(state, MAIN)), { ticketId: view.ticketId, seq: view.seq, receivedAt: 0 });

/**
 * The mark a Report view names: its place in the count, and the time the core accepted it, read from Main's card or
 * else from the Ticket's newest Report. `undefined` while neither is on the page: nothing can be marked or shown yet.
 */
export function reportRefOf(state: State, view: View & { kind: "report" }): InboxReportRef | undefined {
  const receivedAt = reportEntry(state, view)?.report?.receivedAt;
  if (receivedAt !== undefined) return { seq: view.seq, receivedAt };
  const ticket = ticketOf(state, view);
  const latest = ticket?.latestReport;
  return latest?.seq === view.seq ? { seq: view.seq, receivedAt: latest.receivedAt } : undefined;
}

/** The core ignores older Reports; questions need answers, so only the newest unhandled result offers confirmation. */
export function canConfirmReport(state: State, view: View | undefined): view is View & { kind: "report" } {
  if (view?.kind !== "report") return false;
  const latest = ticketOf(state, view)?.latestReport;
  const handled = state.inbox.marks[view.ticketId]?.handled;
  return latest !== undefined && latest.seq === view.seq && isResult(latest.state) && !(handled != null && handled.seq === view.seq);
}

/** Legacy interim documents are disposable; question and not-yet-loaded Reports are kept conservatively. */
export function isOrdinaryProgress(state: State, view: View): boolean {
  if (view.kind !== "report") return false;
  const entry = reportEntry(state, view);
  if (entry?.report?.interview !== undefined || /^question\s/mu.test(entry?.text ?? "")) return false;
  const ticket = ticketOf(state, view);
  if ((ticket?.questions?.length ?? 0) > 0) return false;
  return entry?.report !== undefined && !isResult(entry.report.state);
}

function prefixed<T>(map: ReadonlyMap<string, T>, view: View): Map<string, T> {
  const prefix = `${viewKey(view)}:`;
  const out = new Map<string, T>();
  for (const [key, value] of map) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), value);
  return out;
}
/** A view's row overrides and opened cards, as the plain `Map<rowId, …>` the renderer reads. */
export const overridesFor = (state: State, view: View): Map<string, string> => prefixed(state.rowOverrides, view);
export const cardsFor = (state: State, view: View): Map<string, boolean> => prefixed(state.cardOpen, view);

/** The person's pick in the composer of a view: a Ticket view defaults to its own Executor, everything else to Main. */
export const targetOf = (state: State, view: View): "ticket" | "main" => (view.kind === "ticket" ? (state.targets.get(viewKey(view)) ?? "ticket") : "main");

/**
 * The Ticket a view names, as the list holds it, or else as it was read on its own (`loadTicket`): the list's page
 * holds only the newest Tickets, and an older one opened by a link or a kept tab is still that Ticket. A Report view
 * names the Ticket that sent it. `undefined` for any other view, one not read yet, or one whose read failed.
 */
export function ticketOf(state: State, view: View): Ticket | TicketDetail | undefined {
  const id = view.kind === "ticket" ? view.id : view.kind === "report" ? view.ticketId : undefined;
  if (id === undefined) return undefined;
  const listed = state.tickets.find((ticket) => ticket.ticketId === id);
  if (listed !== undefined) return listed;
  const read = state.ticketViews.get(id);
  return read === undefined || "error" in read ? undefined : read;
}

/** Where the composer of a view sends and the words for it: the pick, unless the Ticket's status rules it out. */
export const destinationOf = (state: State, view: View): Destination => destination(view, ticketOf(state, view)?.status, targetOf(state, view));

/** The catalogue entry of the model a conversation runs now, or `undefined`. */
export function currentCatalogueModel(agent: Agent | undefined): CatalogueItem | undefined {
  const settings = agent?.settings;
  return agent?.catalogue.items.find((item) => item.provider === settings?.model?.provider && item.model === settings?.model?.model);
}

/** The open view's name: Main, All, a new tab, the Ticket's title (a Ticket past the list's page by the read of its own), or a Report's Ticket. */
export function titleOf(state: State, view: View): string {
  if (view.kind === "document") return view.path.split("/").at(-1) || view.path;
  if (view.kind === "report") {
    const ticket = ticketOf(state, view);
    return `Report · ${ticket ? `${ticket.displayId ?? "Ticket"} · ${ticket.title || "Ticket work report"}` : "Ticket work report"}`;
  }
  if (view.kind === "ticket") {
    const ticket = ticketOf(state, view);
    return ticket ? `${ticket.displayId ?? "Ticket"} · ${ticket.title || "Ticket work report"}` : "Ticket work report";
  }
  return view.kind === "main" ? "Main" : view.kind === "all" ? "전체" : view.kind === "jobs" ? "작업" : "새 탭";
}
