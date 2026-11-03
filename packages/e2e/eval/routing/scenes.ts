export const SCENES_VERSION = "1";

export type Stage = "open" | "completed" | "dropped" | "stopped";
export type Category = "follow-up" | "no-wake" | "resume" | "stopped" | "link" | "similar-topic" | "candidate-noise";
export type AttachRule = "required" | "forbidden" | "free";

export interface SceneTicket {
  readonly name: string;
  readonly stage: Stage;
  readonly title: string;
  readonly thread: string;
  readonly attached?: readonly string[];
}

export interface SceneMessage {
  readonly text: string;
  readonly inThread: string;
  readonly addressed: boolean;
  readonly links: readonly string[];
}

export interface SceneExpect {
  readonly accept: readonly string[];
  readonly forbid: readonly string[];
  readonly attach: AttachRule;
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
  | { readonly kind: "create" }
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
};
