import { ticketIdFrom } from "./ticket-alias-kit.ts";

type CardStage = "open" | "completed" | "dropped" | "stopped" | "faulted";
type CardDelivery = "continue" | "resume" | "refused";

type CardStatus = "attention" | "blocked" | "idle";

interface CardQuestion {
  readonly id: string;
  readonly blocking: boolean;
  readonly text: string;
}

interface CandidateCard {
  readonly ticketId: string;
  readonly stage: CardStage;
  readonly title: string;
  readonly goal?: string;
  readonly via: readonly string[];
  readonly model?: string;
  readonly thinking?: string;
  readonly latest?: string;
  readonly delivery: CardDelivery;
  readonly attach?: "possible" | "not-possible";
  readonly status?: CardStatus;
  readonly question?: readonly CardQuestion[];
}

interface ParsedCandidates {
  readonly cards: readonly CandidateCard[];
  // The `+N more candidate tickets` line: how many cards were left out and their ids.
  readonly more: number;
  readonly moreIds: readonly string[];
}

interface ParsedReportLines {
  readonly questions: readonly CardQuestion[];
  readonly withdrawn: readonly { readonly id: string; readonly text: string }[];
  readonly status: string | undefined;
  // The `title:` line that follows `status:` (S8).
  readonly title: string | undefined;
  readonly lastLine: string;
}

const REPORT_QUESTION = /^question (\S+) \((blocking|non-blocking)\): (.*)$/;
const REPORT_WITHDRAWN = /^question (\S+) withdrawn: (.*)$/;
const REPORT_STATUS = /^status: (\S+)$/;
const REPORT_TITLE = /^title: (.*)$/;

// Reads the machine-consumed lines a Report relay gained in S5 (the S5 contract, section 2.3).
export function parseReportLines(relayText: string): ParsedReportLines {
  const lines = relayText.split("\n");
  const questions: CardQuestion[] = [];
  const withdrawn: { id: string; text: string }[] = [];
  let status: string | undefined;
  let title: string | undefined;
  for (const [index, line] of lines.entries()) {
    const question = REPORT_QUESTION.exec(line);
    if (question) {
      questions.push({ id: question[1]!, blocking: question[2] === "blocking", text: question[3]! });
      continue;
    }
    const gone = REPORT_WITHDRAWN.exec(line);
    if (gone) {
      withdrawn.push({ id: gone[1]!, text: gone[2]! });
      continue;
    }
    const found = REPORT_STATUS.exec(line);
    if (found) {
      status = found[1];
      title = REPORT_TITLE.exec(lines[index + 1] ?? "")?.[1];
    }
  }
  return { questions, withdrawn, status, title, lastLine: lines.at(-1) ?? "" };
}

const HEADER = "candidate tickets (";
const CARD = /^- ticket (\S+) \((open|completed|dropped|stopped|faulted)\) "(.*)"$/;
const ATTRIBUTE = /^ {2}(via|goal|latest|delivery|attach|status|question|model|thinking): (.*)$/;
const QUESTION = /^(\S+) \((blocking|non-blocking)\): (.*)$/;
const MORE = /^\+(\d+) more candidate tickets: (.*)$/;

// Reads the machine-consumed candidate block of a relay text (S4 contract, section 2.2). No block: no cards. A card names
// its Ticket `<slug>-<ticketId>`; the parser returns the bare id, as the tools and the core use it.
export function parseCandidates(relayText: string): ParsedCandidates {
  const lines = relayText.split("\n");
  const start = lines.findIndex((line) => line.startsWith(HEADER));
  if (start < 0) return { cards: [], more: 0, moreIds: [] };

  const cards: Record<string, unknown>[] = [];
  let more = 0;
  let moreIds: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line === "") break;
    const card = CARD.exec(line);
    if (card) {
      cards.push({ ticketId: ticketIdFrom(card[1]!), stage: card[2], title: card[3] });
      continue;
    }
    const attribute = ATTRIBUTE.exec(line);
    if (attribute) {
      const [, name, value] = attribute;
      if (name === "question") {
        const question = QUESTION.exec(value!);
        if (!question) throw new Error(`unrecognised question line: ${line}`);
        const card = cards.at(-1)!;
        const items = (card.question ??= []) as CardQuestion[];
        items.push({ id: question[1]!, blocking: question[2] === "blocking", text: question[3]! });
        continue;
      }
      cards.at(-1)![name!] = name === "via" ? value!.split(", ") : value;
      continue;
    }
    const rest = MORE.exec(line);
    if (rest) {
      more = Number(rest[1]);
      moreIds = rest[2]!.split(", ").map((id) => ticketIdFrom(id));
      continue;
    }
    throw new Error(`unrecognised line in the candidate block: ${line}`);
  }
  return { cards: cards as unknown as CandidateCard[], more, moreIds };
}
