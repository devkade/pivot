// The place an overlay takes in the page's history: Back closes what is open over the page instead of leaving the view
// behind it, and a close the page made itself takes that place back out, so a closed overlay never costs a second press.
//
// History state belongs to the browser, so the entry this module pushes carries a token only it knows. A view opened
// from the overlay takes that entry over (`claim`) instead of stacking a second one on it, so Back never spends a press
// on an entry that shows nothing new; a leftover is cleaned when Back lands on it.

/** History state as this page writes it: the entry's place in the page's run of visits, and the overlay that owns it. */
export interface HistoryState {
  readonly visit?: number;
  readonly overlay?: string;
}

/** The window's history in the four calls this module makes; a test drives a stack through the same shape. */
export interface HistoryLike {
  readonly state: () => unknown;
  readonly push: (state: HistoryState, url?: string) => void;
  /** `url`: the address the entry takes; nothing means the one it has. */
  readonly replace: (state: HistoryState, url?: string) => void;
  readonly back: () => void;
  /** Calls `then` when the browser next lands a traversal: the entry a `back` moved to is on screen then. */
  readonly landed: (then: () => void) => void;
}

export interface OverlayHistory {
  /** An overlay opened: one entry above the page's own, unless one is already there. */
  open(): void;
  /** The page closed the overlay itself: take the entry back out, unless something opened above it. */
  close(): void;
  /** Back was pressed: whether that press ended this module's entry, so the overlay it closes is still open. */
  popped(): boolean;
  /**
   * A reload opens the entry an overlay left behind: take it back out, and answer once the browser has landed the page's
   * own entry, so what the boot writes next is written to the entry the page is on.
   */
  reloaded(): Promise<void>;
  /**
   * A view opened from the overlay takes the overlay's entry for its own: the entry is rewritten as the view's, so Back
   * returns to the view before and not to a copy of the one just left. Whether the entry was this module's.
   */
  claim(visit: number, url: string): boolean;
}

const stateOf = (state: unknown): HistoryState => (typeof state === "object" && state !== null ? (state as HistoryState) : {});

/** The page's own place in its run of visits, with no overlay claiming the entry. */
function visited(state: unknown): HistoryState {
  const { visit } = stateOf(state);
  return visit === undefined ? {} : { visit };
}

export function overlayHistory(history: HistoryLike): OverlayHistory {
  // One prefix per page load, so a token never matches one an earlier load left in an entry nobody reads any more.
  const load = Math.random().toString(36).slice(2, 8);
  let token: string | undefined;
  let seq = 0;
  // The page's own Back is a press the browser still owes us: the popstate it lands is not a person's.
  let ours = false;
  return {
    open() {
      if (token !== undefined) return;
      token = `overlay-${load}-${++seq}`;
      history.push({ ...visited(history.state()), overlay: token });
    },
    close() {
      const mine = token;
      token = undefined;
      // Something opened above ours, so Back cannot reach our entry any more; the press that lands on it later is
      // cleaned then. Anything else means the entry this page pushed is still the current one, and Back undoes it.
      if (mine === undefined || stateOf(history.state()).overlay !== mine) return;
      ours = true;
      history.back();
    },
    popped() {
      // A press the browser owes the page for its own Back: it lands here, and it is not a person's, whatever the state
      // of the entry it lands on. Checked first, so an overlay opened in the meantime keeps its token.
      if (ours) {
        ours = false;
        return false;
      }
      const mine = token;
      token = undefined;
      // A leftover entry of an overlay that is already gone: strip its token so it stops claiming one.
      if (stateOf(history.state()).overlay !== undefined) history.replace(visited(history.state()));
      return mine !== undefined;
    },
    reloaded() {
      if (stateOf(history.state()).overlay === undefined) return Promise.resolve();
      history.replace(visited(history.state()));
      const landed = new Promise<void>((resolve) => history.landed(resolve));
      history.back();
      return landed;
    },
    claim(visit, url) {
      const mine = token;
      if (mine === undefined || stateOf(history.state()).overlay !== mine) return false;
      token = undefined;
      history.replace({ visit }, url);
      return true;
    },
  };
}

/** The page's one window history, as an overlay's place in it, shared by the page and its boot. */
export const place = overlayHistory({
  state: () => window.history.state,
  push: (state, url) => window.history.pushState(state, "", url ?? ""),
  replace: (state, url) => window.history.replaceState(state, "", url ?? ""),
  back: () => window.history.back(),
  landed: (then) => window.addEventListener("popstate", then, { once: true }),
});
