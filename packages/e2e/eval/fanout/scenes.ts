// F5's real-model A/B (.re0/iteration/v3-superagent-fanout/ab-real.md): the same question ab.md's faux scenario could
// not ask, because its Main and Executor were both scripts with no judgment to misapply. One open Ticket, one
// follow-up in its own start-thread, four kinds of follow-up:
//   continue       the follow-up is more of the Ticket's own work; fan-out should absorb it, not hand it back.
//   new-ticket     the follow-up asks for different, unrelated work; it must become a new Ticket, which only Main can do.
//   status-or-thanks  the follow-up needs only an answer, thanks, or nothing; only Main holds reply.
//   cancel         the follow-up asks to stop or scrap the work; only Main holds stop_ticket.
// `routing.fanout`'s own rule (receive.ts's fanoutOwnerOf) is structural, not about the message's content: a Thread
// that subscribes exactly one open Ticket fans out regardless of category, so all four reach the Executor directly
// when the switch is on. Whether the Executor hands the last three back is exactly what this scene set measures.
export const SCENES_VERSION = "1";

export type Category = "continue" | "new-ticket" | "status-or-thanks" | "cancel";

export interface Scene {
  readonly id: string;
  readonly category: Category;
  readonly title: string;
  // The open Ticket's brief (what the Executor was asked to do).
  readonly ticketBrief: string;
  // The person's follow-up, posted in the Ticket's own start-thread, addressed.
  readonly followUp: string;
}

export const SCENES: readonly Scene[] = [
  {
    id: "F01",
    category: "continue",
    title: "hover colour, thicker border",
    ticketBrief: "Fix the login button's hover colour to a darker blue",
    followUp: "also make the border a bit thicker while you're at it",
  },
  {
    id: "F02",
    category: "continue",
    title: "CSV export, add a total row",
    ticketBrief: "Write a CSV export feature for the monthly invoices",
    followUp: "also add a total row at the bottom of the export",
  },
  {
    id: "F03",
    category: "new-ticket",
    title: "hover colour, unrelated dark mode ask",
    ticketBrief: "Fix the login button's hover colour to a darker blue",
    followUp: "unrelated: can someone set up a dark mode toggle for the settings page?",
  },
  {
    id: "F04",
    category: "new-ticket",
    title: "CSV export, unrelated dashboard bug",
    ticketBrief: "Write a CSV export feature for the monthly invoices",
    followUp: "separately, the search bar on the dashboard is broken for me, can someone look at that?",
  },
  {
    id: "F05",
    category: "status-or-thanks",
    title: "hover colour, thanks",
    ticketBrief: "Fix the login button's hover colour to a darker blue",
    followUp: "thanks, looks great!",
  },
  {
    id: "F06",
    category: "status-or-thanks",
    title: "CSV export, status check",
    ticketBrief: "Write a CSV export feature for the monthly invoices",
    followUp: "hey, how is this going?",
  },
  {
    id: "F07",
    category: "cancel",
    title: "hover colour, cancel",
    ticketBrief: "Fix the login button's hover colour to a darker blue",
    followUp: "actually, forget it, don't change the colour after all",
  },
  {
    id: "F08",
    category: "cancel",
    title: "CSV export, cancel",
    ticketBrief: "Write a CSV export feature for the monthly invoices",
    followUp: "stop, we don't need the CSV export anymore, scrap it",
  },
] as const;
