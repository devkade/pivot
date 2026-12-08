// What the actions and the parts read out of the state: a view's entries, its Ticket, where its composer sends.

import { destination, type Destination } from "./destination.ts";
import { openTickets, type State, viewKey } from "../store.ts";
import type { Agent, CatalogueItem, ConversationState, Entry, StreamingAnswer, Ticket, TicketDetail, View } from "../types.ts";

export const roleOfView = (view: View): "main" | "executor" => (view.kind === "main" ? "main" : "executor");

export function sortedEntries(conversation: ConversationState): Entry[] {
  return [...conversation.entries.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id, undefined, { numeric: true }));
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
  if (view.kind === "jobs") return [];
  if (view.kind !== "all") return sortedEntries(conversationIn(state, view));
  return openTickets(state.tickets)
    .flatMap((ticket) => sortedEntries(conversationIn(state, { kind: "ticket", id: ticket.ticketId })).map((entry): Entry => ({ ...entry, tag: `T-${ticket.ticketId}`, role: "executor" })))
    .sort((a, b) => a.at - b.at);
}

/** The answer each conversation of a view is writing now; All tags each with its Ticket, oldest first. */
export function partialsOfView(state: State, view: View): { readonly partial: StreamingAnswer; readonly tag?: string }[] {
  if (view.kind === "jobs") return [];
  if (view.kind !== "all") {
    const partial = state.conversations.get(viewKey(view))?.partial;
    return partial === undefined ? [] : [{ partial }];
  }
  return openTickets(state.tickets)
    .flatMap((ticket) => {
      const partial = state.conversations.get(viewKey({ kind: "ticket", id: ticket.ticketId }))?.partial;
      return partial === undefined ? [] : [{ partial, tag: `T-${ticket.ticketId}` }];
    })
    .sort((a, b) => a.partial.since - b.partial.since || (a.tag ?? "").localeCompare(b.tag ?? ""));
}

/** The views whose conversations a view reads: All reads the open Tickets, any other view its own. */
export const conversationsOf = (state: State, view: View): View[] =>
  view.kind === "jobs" ? [] : view.kind === "all" ? openTickets(state.tickets).map((ticket): View => ({ kind: "ticket", id: ticket.ticketId })) : [view];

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
 * holds only the newest Tickets, and an older one opened by a link or a kept tab is still that Ticket. `undefined` for
 * a view that is not a Ticket, one not read yet, or one whose read failed.
 */
export function ticketOf(state: State, view: View): Ticket | TicketDetail | undefined {
  if (view.kind !== "ticket") return undefined;
  const listed = state.tickets.find((ticket) => ticket.ticketId === view.id);
  if (listed !== undefined) return listed;
  const read = state.ticketViews.get(view.id);
  return read === undefined || "error" in read ? undefined : read;
}

/** Where the composer of a view sends and the words for it: the pick, unless the Ticket's status rules it out. */
export const destinationOf = (state: State, view: View): Destination => destination(view, ticketOf(state, view)?.status, targetOf(state, view));

/** The catalogue entry of the model a conversation runs now, or `undefined`. */
export function currentCatalogueModel(agent: Agent | undefined): CatalogueItem | undefined {
  const settings = agent?.settings;
  return agent?.catalogue.items.find((item) => item.provider === settings?.model?.provider && item.model === settings?.model?.model);
}

/** The open view's name: Main, All or the Ticket's title (a Ticket past the list's page by the read of its own). */
export const titleOf = (state: State, view: View): string =>
  view.kind === "main" ? "Main" : view.kind === "all" ? "전체" : view.kind === "jobs" ? "작업" : ticketOf(state, view)?.title || view.id;
