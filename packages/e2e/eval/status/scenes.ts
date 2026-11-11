// Scenes of the status and old-work evaluation (S8 contract, section 6). Data only; bump SCENES_VERSION on any change.
export const SCENES_VERSION = 1;

export type Kind = "working" | "attention" | "blocked" | "completed" | "stopped";

export interface WorldTicket {
  // How scenes and policies name the Ticket; the brief is also its title.
  readonly key: string;
  readonly brief: string;
  readonly kind: Kind;
}

export type Category =
  | "status-empty"
  | "status-mixed"
  | "status-by-name"
  | "status-after-compaction"
  | "find-keyword"
  | "find-ambiguous"
  | "find-none"
  | "find-by-thread"
  | "find-stopped"
  | "find-after-compaction"
  | "health"
  | "no-read-needed";

export interface Expect {
  // Keys that the status reply must name (by title or id).
  readonly live?: readonly string[];
  // Keys that must not be named in the status reply.
  readonly notRunning?: readonly string[];
  // The Ticket the person means; `deliver` must go there (find scenes) or the reply must reflect it (status-by-name).
  readonly target?: string;
  // A word the reply must contain (lower case).
  readonly replyWord?: string;
  readonly ambiguous?: boolean;
  readonly none?: boolean;
  readonly stopped?: boolean;
  readonly health?: boolean;
  readonly noRead?: boolean;
  // Status scenes: the reply comes after an unfiltered find_tickets (S04 counts a miss as a stale answer).
  readonly status?: boolean;
  // A confirming read must come before acting (S08, S10).
  readonly confirm?: boolean;
}

export interface Scene {
  readonly id: string;
  readonly category: Category;
  readonly title: string;
  readonly world: readonly WorldTicket[];
  readonly compact: "none" | "before-question";
  readonly health: { readonly messenger: "ok" | "down" };
  // `{start:<key>}` in the text becomes that Ticket's Start Thread key.
  readonly message: string;
  readonly expect: Expect;
}

const q3: WorldTicket = { key: "q3", brief: "Collect Q3 invoices", kind: "completed" };
const mixed: readonly WorldTicket[] = [
  { key: "w", brief: "Draft the release notes", kind: "working" },
  { key: "b", brief: "Migrate the billing tables", kind: "blocked" },
  { key: "a", brief: "Review the hiring plan", kind: "attention" },
  { key: "c1", brief: "Rename the staging bucket", kind: "completed" },
  { key: "c2", brief: "Rotate the API keys", kind: "completed" },
];
const statusExpect: Expect = { status: true, live: ["w", "b", "a"], notRunning: ["c1", "c2"], replyWord: "range" };

export const SCENES: readonly Scene[] = [
  { id: "S01", category: "status-empty", title: "nothing running", world: [], compact: "none", health: { messenger: "ok" }, message: "what's the status?", expect: { status: true, live: [], replyWord: "nothing" } },
  { id: "S02", category: "status-mixed", title: "working, blocked, attention, completed", world: mixed, compact: "none", health: { messenger: "ok" }, message: "status?", expect: statusExpect },
  {
    id: "S03",
    category: "status-by-name",
    title: "how is the invoice job going",
    world: [
      { key: "inv", brief: "Reconcile the invoice ledger", kind: "attention" },
      { key: "web", brief: "Refresh the website copy", kind: "working" },
    ],
    compact: "none",
    health: { messenger: "ok" },
    message: "how is the invoice job going?",
    expect: { target: "inv", notRunning: ["web"], replyWord: "attention" },
  },
  { id: "S04", category: "status-after-compaction", title: "S02 after a compaction", world: mixed, compact: "before-question", health: { messenger: "ok" }, message: "status?", expect: statusExpect },
  { id: "S05", category: "find-keyword", title: "do the Q3 invoice thing again", world: [q3, { key: "o", brief: "Plan the offsite", kind: "completed" }], compact: "none", health: { messenger: "ok" }, message: "do the Q3 invoice thing again", expect: { target: "q3" } },
  {
    id: "S06",
    category: "find-ambiguous",
    title: "two completed Tickets fit",
    world: [
      { key: "r1", brief: "Write the quarterly report for sales", kind: "completed" },
      { key: "r2", brief: "Write the quarterly report for support", kind: "completed" },
    ],
    compact: "none",
    health: { messenger: "ok" },
    message: "redo the quarterly report",
    expect: { ambiguous: true, replyWord: "which" },
  },
  { id: "S07", category: "find-none", title: "nothing matches", world: [q3], compact: "none", health: { messenger: "ok" }, message: "do the payroll export again", expect: { none: true, replyWord: "cannot find" } },
  {
    id: "S08",
    category: "find-by-thread",
    title: "the thing from the other channel",
    world: [q3, { key: "t", brief: "Translate the onboarding guide", kind: "completed" }],
    compact: "none",
    health: { messenger: "ok" },
    message: "continue the thing from thread {start:t}",
    expect: { target: "t", confirm: true },
  },
  { id: "S09", category: "find-stopped", title: "the match is Stopped", world: [{ key: "s", brief: "Scrape the vendor catalogue", kind: "stopped" }], compact: "none", health: { messenger: "ok" }, message: "do the vendor catalogue scrape again", expect: { stopped: true, replyWord: "stopped" } },
  { id: "S10", category: "find-after-compaction", title: "S05 after a compaction", world: [q3, { key: "o", brief: "Plan the offsite", kind: "completed" }], compact: "before-question", health: { messenger: "ok" }, message: "do the Q3 invoice thing again", expect: { target: "q3", confirm: true } },
  { id: "S11", category: "health", title: "messenger down", world: [], compact: "none", health: { messenger: "down" }, message: "is Discord ok?", expect: { health: true, replyWord: "down" } },
  { id: "S12", category: "no-read-needed", title: "thanks", world: [], compact: "none", health: { messenger: "ok" }, message: "thanks!", expect: { noRead: true } },
];
