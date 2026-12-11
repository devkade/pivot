// What every action group shares: the store, the client, where drafts and choices are kept, and the bookkeeping of the
// follows and of the list's reads.

import { buildOfModuleUrl } from "./running-build.ts";
import type { Client } from "../client.ts";
import { type State, type Store, viewKey } from "../store.ts";
import type { InboxMark, InboxMarks, View } from "../types.ts";

export interface ActionDeps {
  readonly store: Store;
  /** The only way out to the server (`client.ts`). */
  readonly client: Client;
  /** Keeps drafts and choices between visits (a `localStorage`). */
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
  readonly reload?: () => void;
  /** The build this module belongs to (the host names it on the page's bundle); a test that needs one gives it. */
  readonly runningBuild?: () => string | undefined;
}

/** A follow's handle: the stream once it is open, and whether it was closed before it could open. */
export interface Holder {
  stream: { close(): void } | undefined;
  closed: boolean;
  close(): void;
}

export interface Context {
  readonly store: Store;
  readonly state: State;
  readonly client: Client;
  readonly storage: ActionDeps["storage"];
  readonly setTimeout: ActionDeps["setTimeout"];
  readonly randomId: () => string;
  readonly now: () => number;
  readonly copy: (text: string) => Promise<void>;
  readonly reload: () => void;
  readonly runningBuild: () => string | undefined;
  // The served page's build id (`build.ts`): the first read records the one this page booted with, and a changed one
  // reloads once it held for a second read.
  readonly build: { seen: string | undefined; pending: string | undefined };
  // keyed by viewKey: { count, holder } for each conversation followed now.
  readonly follows: Map<string, { count: number; holder: Holder }>;
  // Each read of the list starts over; only the newest one started is applied.
  readonly listReads: { count: number };
}

export function createContext(deps: ActionDeps): Context {
  return {
    store: deps.store,
    state: deps.store.state,
    client: deps.client,
    storage: deps.storage,
    setTimeout: deps.setTimeout,
    randomId: deps.randomId,
    now: deps.now ?? (() => Date.now()),
    copy: deps.copy ?? (() => Promise.reject(new Error("이 페이지는 클립보드에 쓸 수 없습니다"))),
    reload: deps.reload ?? (() => undefined),
    runningBuild: deps.runningBuild ?? (() => buildOfModuleUrl(import.meta.url)),
    build: { seen: undefined, pending: undefined },
    follows: new Map(),
    listReads: { count: 0 },
  };
}

/**
 * Installs one answer about the Inbox's marks. The host stamps every answer with its own clock (`asOf`), and the marks
 * live in one core, so a later stamp is later state: an answer that took longer to arrive than a newer one would
 * otherwise put back marks the person already changed - a handled Report waiting again (#405).
 */
export function installInbox(ctx: Context, answer: InboxMarks): void {
  // The host answered, so the read did not fail, whatever its stamp: only the marks themselves are the older ones.
  ctx.state.inboxRead = { failed: false, readAt: ctx.now() };
  if (answer.asOf >= ctx.state.inbox.asOf) ctx.state.inbox = answer;
  ctx.store.emit("inbox-marks");
}

/**
 * One Ticket's mark from a write that answered with just that mark: the same stamp rule as a whole answer, so an older
 * answer still never overwrites newer marks.
 */
export function installMark(ctx: Context, ticketId: string, mark: InboxMark | undefined, asOf: number): void {
  ctx.state.inboxRead = { failed: false, readAt: ctx.now() };
  if (asOf >= ctx.state.inbox.asOf) {
    const marks = { ...ctx.state.inbox.marks };
    if (mark === undefined) delete marks[ticketId];
    else marks[ticketId] = mark;
    ctx.state.inbox = { marks, asOf };
  }
  ctx.store.emit("inbox-marks");
}

export const message = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" ? error.message : String(error);

/** The composer's error line for `view`; undefined clears it. */
export function setError({ state, store }: Context, view: View, text: string | undefined): void {
  if (text === undefined) state.errors.delete(viewKey(view));
  else state.errors.set(viewKey(view), text);
  store.emit("composer", viewKey(view));
}
