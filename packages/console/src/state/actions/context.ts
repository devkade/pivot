// What every action group shares: the store, the client, where drafts and choices are kept, and the bookkeeping of the
// follows and of the list's reads.

import { draftStorage } from "./saved.ts";
import { buildOfModuleUrl } from "./running-build.ts";
import type { Client } from "../client.ts";
import { type State, type Store, viewKey } from "../store.ts";
import type { InboxMark, InboxMarks, View } from "../types.ts";

export interface ActionDeps {
  readonly store: Store;
  /** The only way out to the server (`client.ts`). */
  readonly client: Client;
  /** Text shares the tab lifetime of held pastes. */
  readonly drafts?: ActionDeps["storage"];
  readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Schedules a follow's retry. */
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
  /** Names a sent message. */
  readonly randomId: () => string;
  /** Stamps when Pivot was last heard from and when a list was read. */
  readonly now?: () => number;
  /** Puts text on the clipboard (/copy); absent, there is none to write to. */
  readonly copy?: (text: string) => Promise<void>;
  /** Loads the page again on new code; absent (a test), the page never reloads itself. */
  readonly reload?: (version?: string) => boolean | void;
  /** The build this module belongs to (the host names it on the page's bundle); a test that needs one gives it. */
  readonly runningBuild?: () => string | undefined;
}

/** A follow's handle: the stream once it is open, and whether it was closed before it could open. */
export interface Holder {
  liveOnly: boolean;
  stream: { close(): void } | undefined;
  closed: boolean;
  close(): void;
}

export interface Context {
  readonly store: Store;
  readonly state: State;
  readonly recalling: Map<string, { count: number; bytes: number }>;
  readonly client: Client;
  readonly storage: ActionDeps["storage"];
  readonly drafts: ActionDeps["storage"];
  readonly setTimeout: ActionDeps["setTimeout"];
  readonly randomId: () => string;
  readonly now: () => number;
  readonly copy: (text: string) => Promise<void>;
  readonly reload: (version?: string) => boolean | void;
  readonly runningBuild: () => string | undefined;
  // The served page's build id (`build.ts`): the first read records the one this page booted with, and a changed one
  // reloads once it held for a second read.
  readonly build: { seen: string | undefined; pending: string | undefined; navigating?: boolean };
  // keyed by viewKey: { count, holder } for each conversation followed now.
  readonly follows: Map<string, { count: number; holder: Holder }>;
  // Each list applies only its newest read, independently of the other.
  readonly listReads: { tickets: number; health: number };
}

export function createContext(deps: ActionDeps): Context {
  return {
    store: deps.store,
    state: deps.store.state,
    recalling: new Map(),
    client: deps.client,
    storage: deps.storage,
    drafts: draftStorage(deps.drafts ?? deps.storage, deps.store.state.unsavedDrafts),
    setTimeout: deps.setTimeout,
    randomId: deps.randomId,
    now: deps.now ?? (() => Date.now()),
    copy: deps.copy ?? (() => Promise.reject(new Error("이 페이지는 클립보드에 쓸 수 없습니다"))),
    reload: deps.reload ?? (() => undefined),
    runningBuild: deps.runningBuild ?? (() => buildOfModuleUrl(import.meta.url)),
    build: { seen: undefined, pending: undefined },
    follows: new Map(),
    listReads: { tickets: 0, health: 0 },
  };
}

/**
 * Puts one answer's marks in place, Ticket by Ticket. The host stamps every answer with its own clock, and the marks
 * live in one core, so a later stamp is later state: an answer that took longer to arrive than a newer one would
 * otherwise put back marks the person already changed - a handled Report waiting again (#405). A write answers about one
 * Ticket, so each Ticket keeps its own stamp: two writes whose answers arrive in reverse order both land, while an
 * answer older than that Ticket's own newest one still changes nothing (#493).
 */
function putMarks(ctx: Context, marks: Readonly<Record<string, InboxMark | undefined>>, tickets: readonly string[], asOf: number): void {
  const stamp = { ...(ctx.state.inbox.stamp ?? {}) };
  const next = { ...ctx.state.inbox.marks };
  for (const ticketId of tickets) {
    // A Ticket is as old as the later of its own newest answer and the last read that covered the Inbox.
    if (asOf < Math.max(stamp[ticketId] ?? 0, ctx.state.inbox.asOf)) continue;
    stamp[ticketId] = asOf;
    const mark = marks[ticketId];
    if (mark === undefined) delete next[ticketId];
    else next[ticketId] = mark;
  }
  ctx.state.inbox = { ...ctx.state.inbox, marks: next, stamp };
}

/** Installs one answer about the whole Inbox: every Ticket it lists, and one it no longer lists, is as of `asOf`. */
export function installInbox(ctx: Context, answer: InboxMarks): void {
  // The host answered, so the read did not fail, whatever its stamp: only the marks themselves are the older ones.
  ctx.state.inboxRead = { failed: false, readAt: ctx.now() };
  const gone = Object.keys(ctx.state.inbox.marks).filter((ticketId) => !(ticketId in answer.marks));
  // The read is what a Ticket with no answer of its own is now known by, and it never walks the whole map back in time.
  if (answer.asOf >= ctx.state.inbox.asOf) ctx.state.inbox = { ...ctx.state.inbox, waiting: answer.waiting, asOf: answer.asOf };
  putMarks(ctx, answer.marks, [...Object.keys(answer.marks), ...gone], answer.asOf);
  ctx.store.emit("inbox-marks");
}

/** One Ticket's mark from a write that answered with just that mark; its stamp orders this Ticket alone. */
export function installMark(ctx: Context, ticketId: string, mark: InboxMark | undefined, asOf: number): void {
  ctx.state.inboxRead = { failed: false, readAt: ctx.now() };
  putMarks(ctx, { [ticketId]: mark }, [ticketId], asOf);
  ctx.store.emit("inbox-marks");
}

/** The host's clock of the newest answer about one Ticket: its own stamp, or the whole read that covered it, whichever is later. */
export function markStamp(ctx: Context, ticketId: string): number {
  return Math.max(ctx.state.inbox.stamp?.[ticketId] ?? 0, ctx.state.inbox.asOf);
}

export const message = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" ? error.message : String(error);

/** The composer's error line for `view`; undefined clears it. */
export function setError({ state, store }: Context, view: View, text: string | undefined): void {
  if (text === undefined) state.errors.delete(viewKey(view));
  else state.errors.set(viewKey(view), text);
  store.emit("composer", viewKey(view));
}
