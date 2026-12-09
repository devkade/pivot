// Parsers for the machine-consumed text of the read tools (S8 contract, section 1.3). Unknown lines throw, so a format change fails loudly.
// A ticket id in that text is `<slug>-<ticketId>`; the parsers return the bare id, so a test can compare it with what the core recorded.
import { ticketIdFrom } from "../src/slug.ts";

interface ListedQuestion {
  readonly id: string;
  readonly blocking: boolean;
  readonly text: string;
}

interface ListedThreads {
  readonly start: string;
  readonly attached: readonly string[];
  readonly more: number;
}

interface ListedTicket {
  readonly ticketId: string;
  readonly status: string;
  readonly title: string;
  readonly threads: ListedThreads;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly assignments: number;
  readonly latest?: string;
  /** The `activity:` fragment of an open Ticket. */
  readonly activity?: string;
  readonly questions: readonly ListedQuestion[];
  readonly moreQuestions: number;
}

interface ParsedList {
  readonly shown: number;
  readonly matching: number;
  readonly asOf: string;
  readonly counts: Readonly<Record<string, number>>;
  readonly items: readonly ListedTicket[];
  readonly truncated?: { readonly shown: number; readonly of: number };
  readonly next?: string;
}

const HEADER = /^tickets: showing (\d+) of (\d+) matching; asof (\S+)$/;
const COUNTS = /^counts: (.*)$/;
const ITEM = /^ticket (\S+) \((\w+)\) "(.*)"$/;
const THREADS = /^ {0,2}threads: (.*)$/;
const TIMES = /^ {0,2}started: (\S+); updated: (\S+); assignments: (\d+)$/;
const LATEST = /^ {2}latest: (.*)$/;
const ACTIVITY = /^ {2}activity: (.*)$/;
const ITEM_QUESTION = /^ {2}question: (\S+) \((blocking|non-blocking)\): (.*)$/;
const MORE_QUESTIONS = /^ {0,2}\+(\d+) more questions$/;
const TRUNCATED = /^truncated: showing (\d+) of (\d+)$/;
const NEXT = /^next: (\S+)$/;

function parseThreads(value: string): ListedThreads {
  const match = /^start (\S+)(?:; attached (.*))?$/.exec(value);
  if (!match) throw new Error(`unrecognised threads value: ${value}`);
  let more = 0;
  const attached: string[] = [];
  for (const part of (match[2] ?? "").split(", ").filter((item) => item !== "")) {
    const rest = /^\+(\d+) more$/.exec(part);
    if (rest) more = Number(rest[1]);
    else attached.push(part);
  }
  return { start: match[1]!, attached, more };
}

type Draft = {
  ticketId: string;
  status: string;
  title: string;
  threads?: ListedThreads;
  startedAt?: string;
  updatedAt?: string;
  assignments?: number;
  latest?: string;
  activity?: string;
  questions: ListedQuestion[];
  moreQuestions: number;
};

export function parseTicketList(text: string): ParsedList {
  const lines = text.split("\n");
  const header = HEADER.exec(lines[0] ?? "");
  if (!header) throw new Error(`unrecognised list header: ${lines[0]}`);
  const countsLine = COUNTS.exec(lines[1] ?? "");
  if (!countsLine) throw new Error(`unrecognised counts line: ${lines[1]}`);
  const counts: Record<string, number> = {};
  for (const part of countsLine[1]!.split(", ")) {
    const pair = /^(\w+) (\d+)$/.exec(part);
    if (!pair) throw new Error(`unrecognised count: ${part}`);
    counts[pair[1]!] = Number(pair[2]);
  }

  const drafts: Draft[] = [];
  let truncated: ParsedList["truncated"];
  let next: string | undefined;
  for (const line of lines.slice(2)) {
    const item = ITEM.exec(line);
    if (item) {
      drafts.push({ ticketId: ticketIdFrom(item[1]!), status: item[2]!, title: item[3]!, questions: [], moreQuestions: 0 });
      continue;
    }
    const cut = TRUNCATED.exec(line);
    if (cut) {
      truncated = { shown: Number(cut[1]), of: Number(cut[2]) };
      continue;
    }
    const cursor = NEXT.exec(line);
    if (cursor) {
      next = cursor[1];
      continue;
    }
    const draft = drafts.at(-1);
    if (!draft) throw new Error(`unrecognised line before the first ticket: ${line}`);
    const threads = THREADS.exec(line);
    const times = TIMES.exec(line);
    const latest = LATEST.exec(line);
    const activity = ACTIVITY.exec(line);
    const question = ITEM_QUESTION.exec(line);
    const more = MORE_QUESTIONS.exec(line);
    if (threads) draft.threads = parseThreads(threads[1]!);
    else if (times) Object.assign(draft, { startedAt: times[1], updatedAt: times[2], assignments: Number(times[3]) });
    else if (latest) draft.latest = latest[1]!;
    else if (activity) draft.activity = activity[1]!;
    else if (question) draft.questions.push({ id: question[1]!, blocking: question[2] === "blocking", text: question[3]! });
    else if (more) draft.moreQuestions = Number(more[1]);
    else throw new Error(`unrecognised line in a ticket block: ${line}`);
  }
  const items = drafts.map((draft) => {
    if (!draft.threads || draft.startedAt === undefined || draft.updatedAt === undefined || draft.assignments === undefined) {
      throw new Error(`incomplete ticket block for ${draft.ticketId}`);
    }
    return draft as ListedTicket;
  });
  return {
    shown: Number(header[1]),
    matching: Number(header[2]),
    asOf: header[3]!,
    counts,
    items,
    ...(truncated ? { truncated } : {}),
    ...(next === undefined ? {} : { next }),
  };
}

interface ParsedDetail {
  readonly ticketId: string;
  readonly status: string;
  readonly title: string;
  readonly stage: string;
  readonly threads: ListedThreads;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly assignments: number;
  readonly brief: string;
  readonly activity?: string;
  readonly latestReport?: { readonly state: string; readonly at: string; readonly text: string };
  readonly evidence?: string;
  readonly outcome?: { readonly state: string; readonly at: string; readonly text: string };
  readonly questions: readonly (ListedQuestion & { readonly askedAt: string })[];
  readonly moreQuestions: number;
  readonly plan?: ParsedPlan;
  readonly planProposal?: ParsedPlan;
}

// The card lines `view-text.ts` writes: a plan/plan proposal header, then its indented fields and one line per criterion.
export interface ParsedPlan {
  readonly ticketId: string;
  readonly rev: number;
  readonly state: string;
  readonly approvedBy?: string;
  readonly title: string;
  readonly goal: string;
  readonly deliverables: string;
  readonly criteria: readonly { readonly id: string; readonly kind: string; readonly required: boolean; readonly status: string; readonly statement: string }[];
}

const DETAIL_QUESTION = /^question: (\S+) \((blocking|non-blocking)\) asked (\S+): (.*)$/;
const DETAIL_PLAN = /^(plan|plan proposal): (\S+) rev (\d+) (\w+)(?: by (\w+))?$/;
const DETAIL_PLAN_FIELD = /^ {2}(title|goal|deliverables): (.*)$/;
const DETAIL_PLAN_CRITERION = /^ {2}criterion (\S+) \((command|artifact|owner), (required|optional)\): (\w+); (.*)$/;

export function parseTicketDetail(text: string): ParsedDetail {
  const lines = text.split("\n");
  const head = ITEM.exec(lines[0] ?? "");
  if (!head) throw new Error(`unrecognised detail header: ${lines[0]}`);
  const detail: Record<string, unknown> = { ticketId: ticketIdFrom(head[1]!), status: head[2], title: head[3], questions: [], moreQuestions: 0 };
  // The plan block being read, if the line belongs to one; its fields and criteria append to it.
  let card:
    | { ticketId: string; rev: number; state: string; approvedBy?: string; title: string; goal: string; deliverables: string; criteria: ParsedPlan["criteria"][number][] }
    | undefined;
  for (const line of lines.slice(1)) {
    const planHead = DETAIL_PLAN.exec(line);
    if (planHead) {
      card = {
        ticketId: planHead[2]!,
        rev: Number(planHead[3]),
        state: planHead[4]!,
        ...(planHead[5] === undefined ? {} : { approvedBy: planHead[5] }),
        title: "",
        goal: "",
        deliverables: "",
        criteria: [],
      };
      detail[planHead[1] === "plan" ? "plan" : "planProposal"] = card;
      continue;
    }
    if (card !== undefined) {
      const field = DETAIL_PLAN_FIELD.exec(line);
      if (field) {
        if (field[1] === "title") card.title = field[2]!;
        else if (field[1] === "goal") card.goal = field[2]!;
        else card.deliverables = field[2]!;
        continue;
      }
      const criterion = DETAIL_PLAN_CRITERION.exec(line);
      if (criterion) {
        card.criteria.push({ id: criterion[1]!, kind: criterion[2]!, required: criterion[3] === "required", status: criterion[4]!, statement: criterion[5]! });
        continue;
      }
    }
    const stage = /^stage: (\S+)$/.exec(line);
    const threads = /^threads: (.*)$/.exec(line);
    const times = /^started: (\S+); updated: (\S+); assignments: (\d+)$/.exec(line);
    const brief = /^brief: (.*)$/.exec(line);
    const activity = /^activity: (.*)$/.exec(line);
    const latest = /^latest report: (\w+) at (\S+): (.*)$/.exec(line);
    const evidence = /^evidence: (.*)$/.exec(line);
    const outcome = /^outcome: (\w+) at (\S+): (.*)$/.exec(line);
    const question = DETAIL_QUESTION.exec(line);
    const more = /^\+(\d+) more questions$/.exec(line);
    if (stage) detail.stage = stage[1];
    else if (threads) detail.threads = parseThreads(threads[1]!);
    else if (times) Object.assign(detail, { startedAt: times[1], updatedAt: times[2], assignments: Number(times[3]) });
    else if (brief) detail.brief = brief[1];
    else if (activity) detail.activity = activity[1];
    else if (latest) detail.latestReport = { state: latest[1], at: latest[2], text: latest[3] };
    else if (evidence) detail.evidence = evidence[1];
    else if (outcome) detail.outcome = { state: outcome[1], at: outcome[2], text: outcome[3] };
    else if (question) (detail.questions as unknown[]).push({ id: question[1], blocking: question[2] === "blocking", askedAt: question[3], text: question[4] });
    else if (more) detail.moreQuestions = Number(more[1]);
    else throw new Error(`unrecognised line in a ticket detail: ${line}`);
  }
  return detail as unknown as ParsedDetail;
}

interface ParsedHealth {
  readonly count: number;
  readonly asOf: string;
  readonly entries: readonly { readonly key: string; readonly status: string; readonly updated: string; readonly detail?: string }[];
  readonly more: number;
}

export function parseHealth(text: string): ParsedHealth {
  const lines = text.split("\n");
  const header = /^health: (\d+) (?:entries|entry); asof (\S+)$/.exec(lines[0] ?? "");
  if (!header) throw new Error(`unrecognised health header: ${lines[0]}`);
  const entries: { key: string; status: string; updated: string; detail?: string }[] = [];
  let more = 0;
  for (const line of lines.slice(1)) {
    const entry = /^health (\S+) status=(ok|degraded|down) updated=(\S+)(?: detail=(.*))?$/.exec(line);
    if (entry) {
      entries.push({ key: entry[1]!, status: entry[2]!, updated: entry[3]!, ...(entry[4] === undefined ? {} : { detail: entry[4] }) });
      continue;
    }
    const rest = /^\+(\d+) more entries$/.exec(line);
    if (!rest) throw new Error(`unrecognised health line: ${line}`);
    more = Number(rest[1]);
  }
  return { count: Number(header[1]), asOf: header[2]!, entries, more };
}
