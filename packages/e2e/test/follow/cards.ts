// The candidate block of a Trigger relay (S4 contract section 2.2) as the scripted Main reads it. Only the fixed,
// machine-consumed fields are read; no prose is matched.
import { ticketIdFrom } from "@pivot/core";

export interface Card {
  readonly ticketId: string;
  readonly stage: string;
  readonly via: readonly string[];
  readonly delivery: string;
  readonly attach: string | undefined;
}

const HEADER = "candidate tickets (";
const CARD = /^- ticket (\S+) \((\S+)\) /;
const ATTRIBUTE = /^ {2}(via|delivery|attach): (.*)$/;

export function parseCards(relayText: string): Card[] {
  const lines = relayText.split("\n");
  const start = lines.findIndex((line) => line.startsWith(HEADER));
  if (start < 0) return [];
  const cards: { ticketId: string; stage: string; via: string[]; delivery: string; attach: string | undefined }[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line === "") break;
    const card = CARD.exec(line);
    if (card) {
      cards.push({ ticketId: ticketIdFrom(card[1]!), stage: card[2]!, via: [], delivery: "", attach: undefined });
      continue;
    }
    const attribute = ATTRIBUTE.exec(line);
    const current = cards.at(-1);
    if (!attribute || !current) continue;
    if (attribute[1] === "via") current.via = attribute[2]!.split(", ");
    else if (attribute[1] === "delivery") current.delivery = attribute[2]!;
    else current.attach = attribute[2]!;
  }
  return cards;
}
