// What the page reads from the host besides a conversation: the Ticket list, the Health board, the access, one Ticket.

import { collectPages, joinReads, SECTION_STATUSES } from "../model.ts";
import type { Access, HealthRow, InboxMarks, Page, PlanCard, Ticket, TicketRead, UpdateInfo, View } from "../types.ts";
import type { Context } from "./context.ts";
import { message } from "./context.ts";
import { samePlan } from "../inbox.ts";

// The list reads: the in-flight section whole, in pages of the most the host allows; the finished one a page at a time.
const IN_FLIGHT_PAGE = 25;
const FINISHED_PAGE = 20;

const ticketPage = (ctx: Context, statuses: readonly string[], limit: number) => (cursor: string | undefined) => {
  const query = new URLSearchParams(statuses.map((status) => ["status", status]));
  query.set("limit", String(limit));
  if (cursor !== undefined) query.set("cursor", cursor);
  return ctx.client.request<Page<Ticket>>(`/api/tickets?${query}`);
};

/**
 * Reads the list: every in-flight Ticket, following the cursor to its end (a quiet one never drops off), and the
 * finished ones up to the pages the person asked for, with how many there are in all (#149). A failed read keeps the
 * list it had and marks it stale; it says nothing about the follows' connection. Each read of the list starts over;
 * only the newest one started is applied, so an older answer arriving late (or a "더 보기" racing a refresh) never puts
 * back a shorter list.
 */
export async function refreshTickets(ctx: Context): Promise<void> {
  const { state, store } = ctx;
  const read = ++ctx.listReads.count;
  const wanted = state.finishedPages * FINISHED_PAGE;
  try {
    const [open, done] = await Promise.all([
      collectPages(ticketPage(ctx, SECTION_STATUSES.inFlight, IN_FLIGHT_PAGE)),
      collectPages(ticketPage(ctx, SECTION_STATUSES.finished, FINISHED_PAGE), (items) => items.length < wanted),
    ]);
    if (read !== ctx.listReads.count) return;
    state.tickets = joinReads(open.items, done.items);
    state.finished = { total: SECTION_STATUSES.finished.reduce((sum, status) => sum + (done.counts?.[status] ?? 0), 0), more: done.next !== undefined };
    state.ticketsRead = { failed: false, readAt: ctx.now() };
  } catch {
    if (read !== ctx.listReads.count || state.ticketsRead.failed) return;
    state.ticketsRead = { ...state.ticketsRead, failed: true };
  }
  store.emit("tickets");
  // The marks are durable in the core and may have moved on another device; every Ticket read brings them along.
  void refreshInbox(ctx);
  void refreshPlans(ctx);
}

/** The Inbox's marks: what a person opened, handled and set aside, kept in the core. A failed read keeps the last marks. */
export async function refreshInbox(ctx: Context): Promise<void> {
  const { state, store } = ctx;
  try {
    const answer = await ctx.client.request<InboxMarks>("/api/inbox");
    // An older host answers a route it does not know; only an answer carrying marks is one this page can draw.
    if (typeof answer !== "object" || answer === null || typeof answer.marks !== "object" || answer.marks === null) throw new Error("no Inbox marks");
    state.inbox = answer;
    state.inboxRead = { failed: false, readAt: ctx.now() };
  } catch {
    state.inboxRead = { ...state.inboxRead, failed: true };
  }
  store.emit("inbox-marks");
}

/** The plan cards waiting for a person (GET /api/plans): a standalone plan at the create gate or a Ticket revision. A card
 * opened in the body pane is kept current by this read, and leaves the pane with its row once it is no longer waiting (a
 * decision, or another hand on the card). */
export async function refreshPlans(ctx: Context): Promise<void> {
  const { state, store } = ctx;
  try {
    const plans = await ctx.client.request<readonly PlanCard[]>("/api/plans");
    if (!Array.isArray(plans)) throw new Error("no plan list");
    state.plans = plans;
    const open = state.planOpen;
    if (open !== undefined) state.planOpen = plans.find((plan) => samePlan(plan, open));
    state.plansRead = { failed: false, readAt: ctx.now() };
  } catch {
    state.plansRead = { ...state.plansRead, failed: true };
  }
  store.emit("plans");
}

/** "더 보기" under the finished section: one more page of it, read with the rest of the list. */
export function showMoreFinished(ctx: Context): Promise<void> {
  ctx.state.finishedPages += 1;
  return refreshTickets(ctx);
}

// A failed read keeps the entries of the last read that worked, and says so.
export async function refreshHealth(ctx: Context): Promise<void> {
  const { state, store } = ctx;
  try {
    state.health = { entries: (await ctx.client.request<{ entries: HealthRow[] }>("/api/health")).entries, failed: false, readAt: ctx.now() };
  } catch {
    state.health = { ...state.health, failed: true };
  }
  store.emit("health");
}

export async function refreshAccess(ctx: Context): Promise<void> {
  try {
    ctx.state.access = await ctx.client.request<Access>("/api/access");
  } catch {
    return;
  }
  ctx.store.emit("access");
}

/**
 * This checkout's stand against its origin (`/api/update`), re-read on a timer like the Health board. A host without the
 * check answers `unavailable`, and then there is no chip: an older Pivot is left exactly as it was.
 */
export async function refreshUpdate(ctx: Context): Promise<void> {
  try {
    const info = await ctx.client.request<UpdateInfo>("/api/update");
    // The shape is checked here, at the boundary: the chip maps these lists as it draws, and an answer from another
    // version must leave no chip rather than throw inside a render.
    if (typeof info?.kind !== "string" || typeof info.checkedAt !== "number" || !Array.isArray(info.commits) || !Array.isArray(info.notes) || !Array.isArray(info.needs)) {
      throw new Error("no update state");
    }
    ctx.state.update = info;
  } catch {
    // The chip goes with the answer that would have drawn it: a host that cannot say draws nothing, never a stale count.
    if (ctx.state.update === undefined) return;
    ctx.state.update = undefined;
  }
  ctx.store.emit("update");
}

/**
 * Reads one Ticket's view (`/api/tickets/<id>`: its status, outcome, times and Assignments) into `ticketViews`, for
 * a Ticket the list's page does not hold and for an ended Ticket's summary. A failed read is kept as `{ error }`.
 */
export async function loadTicket(ctx: Context, view: View & { kind: "ticket" }): Promise<void> {
  try {
    ctx.state.ticketViews.set(view.id, await ctx.client.request<TicketRead>(`/api/tickets/${encodeURIComponent(view.id)}`));
  } catch (error) {
    ctx.state.ticketViews.set(view.id, { error: message(error) });
  }
  ctx.store.emit("ticket", view.id);
}
