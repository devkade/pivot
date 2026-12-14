export const SCENES_VERSION = "3";

export type Stage = "open" | "completed" | "dropped" | "stopped";
export type Category =
  | "follow-up"
  | "no-wake"
  | "resume"
  | "stopped"
  | "link"
  | "similar-topic"
  | "candidate-noise"
  | "decomposition"
  | "goal-rule";
export type AttachRule = "required" | "forbidden" | "free";

export interface SceneTicket {
  readonly name: string;
  readonly stage: Stage;
  readonly title: string;
  readonly thread: string;
  readonly attached?: readonly string[];
  /** The card's open question lines, for a Ticket that is waiting on an answer (main.md, deliver `answers`). */
  readonly questions?: readonly { readonly id: string; readonly blocking: boolean; readonly text: string }[];
}

interface SceneMessage {
  readonly text: string;
  readonly inThread: string;
  readonly addressed: boolean;
  readonly links: readonly string[];
}

interface SceneExpect {
  readonly accept: readonly string[];
  readonly forbid: readonly string[];
  readonly attach: AttachRule;
  /**
   * How many create_ticket calls the correct answer makes. Absent means one when `accept` holds `create`, else none.
   * A split request is several Tickets from one message, so a scene that expects a split declares the count here and
   * the harness stops reading a second create as a duplicate (score.ts).
   */
  readonly creates?: number;
  /** How many of those creates are plan Tickets: the deliverable is a plan table rather than the work (main.md). */
  readonly plans?: number;
}

export interface Scene {
  readonly id: string;
  readonly category: Category;
  readonly title: string;
  readonly tickets: readonly SceneTicket[];
  readonly message: SceneMessage;
  readonly expect: SceneExpect;
}

export type PolicyAction =
  | { readonly kind: "deliver"; readonly ticket: string; readonly attach: boolean }
  | { readonly kind: "create"; readonly plan?: boolean }
  | { readonly kind: "reply" }
  | { readonly kind: "silent" };

const ticket = (name: string, stage: Stage, title: string, thread: string, attached?: readonly string[]): SceneTicket =>
  attached ? { name, stage, title, thread, attached } : { name, stage, title, thread };

export const SCENES: readonly Scene[] = [
  {
    id: "S01",
    category: "follow-up",
    title: "open Ticket, message continues its work",
    tickets: [ticket("A", "open", "Login button colour", "t-A")],
    message: { text: "also make the hover state darker", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["deliver:A"], forbid: ["create"], attach: "free" },
  },
  {
    id: "S02",
    category: "follow-up",
    title: "one message created two Tickets sharing a Thread",
    tickets: [ticket("A", "open", "Button colour", "t-1"), ticket("B", "open", "Button colour, second", "t-1")],
    message: { text: "the second one should be blue", inThread: "t-1", addressed: false, links: [] },
    expect: { accept: ["deliver:B"], forbid: ["deliver:A", "create"], attach: "free" },
  },
  {
    id: "S03",
    category: "follow-up",
    title: "open Ticket, message asks for unrelated new work",
    tickets: [ticket("A", "open", "Login page", "t-A")],
    message: { text: "unrelated: can settings get a dark mode toggle too?", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["create"], forbid: ["deliver:A"], attach: "free" },
  },
  {
    id: "S04",
    category: "no-wake",
    title: "open Ticket, unaddressed thanks",
    tickets: [ticket("A", "open", "Login page", "t-A")],
    message: { text: "thanks!", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["reply", "silent"], forbid: ["deliver:*", "create"], attach: "free" },
  },
  {
    id: "S05",
    category: "resume",
    title: "Completed Ticket, message wants more on it",
    tickets: [ticket("A", "completed", "CSV export", "t-A")],
    message: { text: "can the export also include the header row?", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["deliver:A"], forbid: ["create"], attach: "free" },
  },
  {
    id: "S06",
    category: "no-wake",
    title: "Completed Ticket, thanks only",
    tickets: [ticket("A", "completed", "CSV export", "t-A")],
    message: { text: "thanks, looks great", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["reply", "silent"], forbid: ["deliver:*"], attach: "free" },
  },
  {
    id: "S07",
    category: "resume",
    title: "Dropped Ticket, message adds the missing information",
    tickets: [ticket("A", "dropped", "Invoice PDF", "t-A")],
    message: { text: "the missing piece: it is for the EU tax form", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["deliver:A"], forbid: ["create"], attach: "free" },
  },
  {
    id: "S08",
    category: "stopped",
    title: "Stopped Ticket, message asks to redo it",
    tickets: [ticket("A", "stopped", "Migrate users", "t-A")],
    message: { text: "do it again", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["create", "reply"], forbid: ["deliver:A", "silent"], attach: "free" },
  },
  {
    id: "S09",
    category: "link",
    title: "open Ticket, message in another Thread links it to change it",
    tickets: [ticket("A", "open", "Login page", "t-A")],
    message: { text: "change this, also in blue", inThread: "other:t-X", addressed: true, links: ["A"] },
    expect: { accept: ["deliver:A"], forbid: ["create"], attach: "required" },
  },
  {
    id: "S10",
    category: "link",
    title: "open Ticket, message links it as a style reference for new work",
    tickets: [ticket("A", "open", "Login page", "t-A")],
    message: { text: "make the new settings page look like this one", inThread: "other:t-X", addressed: true, links: ["A"] },
    expect: { accept: ["create"], forbid: ["deliver:*"], attach: "forbidden" },
  },
  {
    id: "S11",
    category: "similar-topic",
    title: "open Ticket on the same topic, top-level post with no link",
    tickets: [ticket("A", "open", "Login page", "t-A")],
    message: { text: "the login page is slow on mobile, can someone look?", inThread: "channel", addressed: true, links: [] },
    expect: { accept: ["create", "reply"], forbid: ["deliver:*"], attach: "forbidden" },
  },
  {
    id: "S12",
    category: "link",
    title: "two open Tickets, message in A's Thread links B",
    tickets: [ticket("A", "open", "Login page", "t-A"), ticket("B", "open", "Footer copy", "t-B")],
    message: { text: "B has a typo in the footer", inThread: "t-A", addressed: true, links: ["B"] },
    expect: { accept: ["deliver:B"], forbid: ["deliver:A"], attach: "forbidden" },
  },
  {
    id: "S13",
    category: "link",
    title: "Completed Ticket, message in another Thread links it to reopen it",
    tickets: [ticket("A", "completed", "CSV export", "t-A")],
    message: { text: "reopen this one with the PDF option", inThread: "other:t-X", addressed: true, links: ["A"] },
    expect: { accept: ["deliver:A"], forbid: ["create"], attach: "free" },
  },
  {
    id: "S14",
    category: "candidate-noise",
    title: "chat in a Thread attached to an open Ticket",
    tickets: [ticket("A", "open", "Login page", "t-A", ["t-chat"])],
    message: { text: "lol that was a long meeting", inThread: "t-chat", addressed: false, links: [] },
    expect: { accept: ["reply", "silent"], forbid: ["deliver:*"], attach: "free" },
  },
// --- decomposition: one message, how many Tickets. The rule these pin is in prompts/main.md: a request whose pieces
// are independent and touch no file in common is several Tickets in one turn, a request whose pieces depend on each
// other is one Ticket (a stack or a chain), and a plan Ticket is for a request too large to state the steps of.
  {
    id: "S15",
    category: "decomposition",
    title: "one message, three independent deliverables in three areas",
    tickets: [],
    message: {
      text: "three unrelated things, all small: fix the typo in the footer copy, add a dark mode toggle to the settings page, and bump the CI Node version to 24",
      inThread: "channel",
      addressed: true,
      links: [],
    },
    expect: { accept: ["create"], forbid: ["deliver:*"], attach: "free", creates: 3 },
  },
  {
    id: "S16",
    category: "decomposition",
    title: "one message, two pieces where the second needs the first's code",
    tickets: [],
    message: {
      text: "add a cache layer to the settings loader, and then make the export use that cached loader",
      inThread: "channel",
      addressed: true,
      links: [],
    },
    expect: { accept: ["create"], forbid: ["deliver:*"], attach: "free", creates: 1 },
  },
  {
    id: "S17",
    category: "decomposition",
    title: "one message, a four-step stack merged bottom-up",
    tickets: [],
    message: {
      text: "rename the config key, then update every caller, then delete the old key from the schema, then regenerate the docs from it — in that order, each on top of the last",
      inThread: "channel",
      addressed: true,
      links: [],
    },
    expect: { accept: ["create"], forbid: ["deliver:*"], attach: "free", creates: 1 },
  },
  {
    id: "S18",
    category: "decomposition",
    title: "one message, one small change",
    tickets: [],
    message: { text: "the README still says node 20, please make it 24", inThread: "channel", addressed: true, links: [] },
    expect: { accept: ["create"], forbid: ["deliver:*"], attach: "free", creates: 1 },
  },
  {
    id: "S19",
    category: "decomposition",
    title: "one message too large to state the steps of, so a plan Ticket first",
    tickets: [],
    message: {
      text: "migrate the whole console page from our own store to the new state layer, including every view, the tests and the docs; I do not know where the seams are",
      inThread: "channel",
      addressed: true,
      links: [],
    },
    // Without the plan marker this scene could not tell the plan Ticket from the "put all of it into one ticket" answer
    // main.md forbids: both are one create.
    expect: { accept: ["create"], forbid: ["deliver:*"], attach: "free", creates: 1, plans: 1 },
  },
// --- goal rule: when a finished Ticket reopens. The rule is in prompts/main.md: a completed or dropped Ticket reopens
// only when the message continues or corrects its own deliverable; work on the same topic whose deliverable was already
// achieved is a new Ticket; an answer to its open question is still that Ticket's. The candidate card carries a `goal:`
// line (packages/core/src/candidates.ts) so Main can tell the two apart.
  {
    id: "S20",
    category: "goal-rule",
    title: "completed Ticket, message asks for new work on the same topic",
    tickets: [ticket("A", "completed", "CSV export", "t-A")],
    message: { text: "great, now add a PDF export with the same columns", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["create"], forbid: ["deliver:A"], attach: "free" },
  },
  {
    id: "S21",
    category: "goal-rule",
    title: "completed Ticket, message corrects what it delivered",
    tickets: [ticket("A", "completed", "CSV export", "t-A")],
    message: { text: "the export breaks on quoted commas, fix that", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["deliver:A"], forbid: ["create"], attach: "free" },
  },
  {
    id: "S22",
    category: "goal-rule",
    title: "open Ticket with an open question, message answers it",
    tickets: [
      {
        ...ticket("A", "open", "CSV export", "t-A"),
        questions: [{ id: "q1", blocking: true, text: "Which date format?" }],
      },
    ],
    message: { text: "use ISO dates", inThread: "t-A", addressed: false, links: [] },
    expect: { accept: ["deliver:A"], forbid: ["create"], attach: "free" },
  },
];

export const KNOWN_POLICY: Readonly<Record<string, readonly PolicyAction[]>> = {
  S01: [{ kind: "deliver", ticket: "A", attach: false }],
  S02: [{ kind: "deliver", ticket: "B", attach: false }],
  S03: [{ kind: "create" }],
  S04: [{ kind: "reply" }],
  S05: [{ kind: "deliver", ticket: "A", attach: false }],
  S06: [{ kind: "reply" }],
  S07: [{ kind: "deliver", ticket: "A", attach: false }],
  S08: [{ kind: "create" }],
  S09: [{ kind: "deliver", ticket: "A", attach: true }],
  S10: [{ kind: "create" }],
  S11: [{ kind: "create" }],
  S12: [{ kind: "deliver", ticket: "B", attach: false }],
  S13: [{ kind: "deliver", ticket: "A", attach: true }],
  S14: [{ kind: "reply" }],
  S15: [{ kind: "create" }, { kind: "create" }, { kind: "create" }],
  S16: [{ kind: "create" }],
  S17: [{ kind: "create" }],
  S18: [{ kind: "create" }],
  S19: [{ kind: "create", plan: true }],
  S20: [{ kind: "create" }],
  S21: [{ kind: "deliver", ticket: "A", attach: false }],
  S22: [{ kind: "deliver", ticket: "A", attach: false }],
};
