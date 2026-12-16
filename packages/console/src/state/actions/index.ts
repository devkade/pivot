// What a person can do, for both shells: open a view, send, load older entries, change the model, stop Main or a
// Ticket, fold a row. Each action writes the store and emits the topic that changed; none touches the DOM, so the same
// answer given in either shell lands in the one state both read. `client` is the only way out to the server
// (`client.ts`). The groups are split by what they touch; `createActions` joins them.

import { MAIN, viewKey } from "../store.ts";
import type { MessageMode, View } from "../types.ts";
import { agentActions } from "./agent.ts";
import { attachmentActions } from "./attachments.ts";
import { pasteActions } from "./pastes.ts";
import { answerActions } from "./answer.ts";
import { baselineBuild, hasTransientWork, refreshBuild } from "./build.ts";
import { compactionActions } from "./compaction.ts";
import { announce, setConnected } from "./connection.ts";
import { type ActionDeps, type Context, createContext } from "./context.ts";
import { conversationActions, memoryActions, reportCache } from "./conversation.ts";
import { followOne, reopenFollows, watch } from "./follow.ts";
import { frameActions, uiActions } from "./frame.ts";
import { pendingActions } from "./pending.ts";
import { inboxActions } from "./inbox.ts";
import { loadTicket, refreshAccess, refreshHealth, refreshInbox, refreshTickets, refreshUpdate, showMoreFinished } from "./lists.ts";
import { updateActions } from "./update.ts";

export { savedChoices } from "./saved.ts";
export { cardsFor, conversationsOf, currentCatalogueModel, destinationOf, entriesOfView, overridesFor, partialsOfView, reportEntry, reportRefOf, sortedEntries, ticketOf, titleOf } from "./selectors.ts";
export type { ActionDeps } from "./context.ts";

/**
 * `view`, or Main when it names a Ticket the host does not know: a link to a deleted or mistyped Ticket, or to one of
 * its Reports, opens Main.
 */
async function resolve(ctx: Context, view: View): Promise<View> {
  const id = view.kind === "ticket" ? view.id : view.kind === "report" ? view.ticketId : undefined;
  if (id === undefined || ctx.state.tickets.some((ticket) => ticket.ticketId === id)) return view;
  try {
    await ctx.client.request(`/api/tickets/${encodeURIComponent(id)}`);
    return view;
  } catch (error) {
    // Only the host's answer about the id (no such Ticket, or not an id at all) sends the link to Main; a host that
    // is down leaves the link's view open, and its conversation says why it is empty.
    const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
    return status === 404 || status === 400 ? MAIN : view;
  }
}

/** The saved input setting and, when different, the mode used for delivery. */
export interface InputRow {
  readonly mode: MessageMode;
  readonly runningMode?: MessageMode;
  readonly path: string;
  readonly inEffect: boolean;
}

function serverActions(ctx: Context) {
  let inputRead = 0;
  function applyInputMode(row: InputRow) {
    // A read started before a save must not roll the input mode back.
    inputRead++;
    const mode = row.runningMode ?? (row.inEffect ? row.mode : undefined);
    if (mode !== undefined && mode !== ctx.state.inputMode) {
      ctx.state.inputMode = mode;
      ctx.store.emit("input-mode");
    }
  }
  return {
    applyInputMode,
    async readInputMode() {
      const read = ++inputRead;
      const { input } = await ctx.client.request<{ input: InputRow }>("/api/input");
      if (read === inputRead) applyInputMode(input);
      return input;
    },
    /** The client's own request, for a part that lists what a host route returns (the panel's Jobs, Models, Extensions). */
    request: ctx.client.request,
    setConnected: (connected: boolean, detail?: string) => setConnected(ctx, connected, detail),
    announce: (text: string) => announce(ctx, text),
    watch: (view: View) => watch(ctx, view),
    /**
     * Follows Main until the returned release is called, whatever is open. Main's new entries are the page's signal that
     * the Tickets changed (one started, one finished): All and a Ticket view do not show Main, yet still need it.
     */
    followTicketChanges: (liveOnly = false) => followOne(ctx, MAIN, liveOnly),
    /** Retry now: every follow reopens at once instead of after its delay, and the list and the Health board are read. */
    reconnect() {
      reopenFollows(ctx);
      void refreshTickets(ctx);
      void refreshHealth(ctx);
    },
    refreshTickets: () => refreshTickets(ctx),
    refreshInbox: () => refreshInbox(ctx),
    showMoreFinished: () => showMoreFinished(ctx),
    refreshHealth: () => refreshHealth(ctx),
    /** Record the bundle this page loaded, before the first check (`build.ts`). */
    baselineBuild: () => baselineBuild(ctx),
    /** Reload the page when the host serves a new build of it (`build.ts`). */
    refreshBuild: () => refreshBuild(ctx),
    hasTransientWork: () => hasTransientWork(ctx),
    refreshAccess: () => refreshAccess(ctx),
    refreshUpdate: () => refreshUpdate(ctx),
    loadTicket: (view: View & { kind: "ticket" }) => loadTicket(ctx, view),
    resolve: (view: View) => resolve(ctx, view),
  };
}

/**
 * The actions over `store`. `client` reaches the server, `storage` keeps drafts and choices between visits,
 * `setTimeout` schedules a follow's retry, `randomId` names a sent message and `now` stamps when Pivot was last heard
 * from and when a list was read.
 */
export function createActions(deps: ActionDeps) {
  const ctx = createContext(deps);
  const reports = reportCache(ctx);
  ctx.state.reports = reports;
  return {
    watchReport(view: View & { kind: "report" }, failed: (status: number) => void) {
      let active = true;
      try {
        const request = reports.acquire(view.ticketId, view.seq);
        void request.promise.then(() => {
          if (!active) return;
          ctx.store.emit("conversation", viewKey(view));
          ctx.store.emit("composer", viewKey(view));
        }, (error) => {
          if (active) failed(error?.status ?? 0);
        });
        return () => {
          active = false;
          request.release();
        };
      } catch (error) {
        // A revoked cache refuses even a new acquisition.
        if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
        failed(403);
        return undefined;
      }
    },
    ...serverActions(ctx),
    ...frameActions(ctx),
    ...inboxActions(ctx),
    ...uiActions(ctx),
    ...conversationActions(ctx),
    ...pendingActions(ctx),
    ...memoryActions(ctx),
    ...answerActions(ctx),
    ...attachmentActions(ctx),
    ...pasteActions(ctx),
    ...agentActions(ctx),
    ...compactionActions(ctx),
    ...updateActions(ctx),
  };
}

export type Actions = ReturnType<typeof createActions>;
