#!/usr/bin/env node
// Cuts candidate cases out of a snapshot of a live Pivot session database, for the real-model resume evaluation
// (`run.ts`, `cases.ts`). It reads, it never writes, and it prints JSON lines so the cases can be labelled by hand:
// the recorded action in each line is what the prompt at the time produced, which is what a label is checked against,
// never copied from.
//
//   node packages/e2e/eval/routing/history/extract.ts <pivot.sqlite> [--conversation 1]
//
// The database must be a copy, opened read-only: `immutable=1` on a snapshot a running instance is not writing.
// A case is one turn Main received with a candidate card. `say` is the person's words after the card, `did` is what
// Main called next in that turn, and `goal` is the first line of the candidate Ticket's brief — the line the #717 card
// shows. Ticket numbers come from creation order, which is the order `numberIn` allocates them in (ticket-names.ts).
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { conversation: { type: "string", default: "1" } },
});
const path = positionals[0];
if (path === undefined) {
  console.error("usage: extract.ts <pivot.sqlite> [--conversation 1]");
  process.exit(2);
}

const db = new DatabaseSync(path, { readOnly: true });
const conversation = Number(values.conversation);

const tickets = db
  .prepare("select json_extract(record,'$.input.ticketId') tid, json_extract(record,'$.input.brief') brief, min(id) first from tasks where kind='pivot.ticket' group by tid")
  .all() as { tid: string; brief: string | null; first: number }[];
tickets.sort((a, b) => a.first - b.first);
const goalByNumber = new Map<number, string>();
tickets.forEach((ticket, index) => {
  goalByNumber.set(index + 1, (ticket.brief ?? "").split("\n").find((line) => line.trim() !== "")?.trim() ?? "");
});

const rows = db.prepare("select id, record from entries where conversation_id = ? order by id").all(conversation) as { id: number; record: string }[];
const entries = rows.map((row) => ({ id: row.id, record: JSON.parse(row.record) as { kind: string; model?: { role: string; content: unknown }[] } }));

interface Card {
  number: number;
  stage: string;
  title: string;
  fields: Record<string, string>;
}

function cardsOf(text: string): Card[] {
  const cards: Card[] = [];
  for (const line of text.split("\n")) {
    const head = /^- ticket T-(\d+) \((open|completed|dropped|stopped|faulted|failed)\) "(.*)"$/.exec(line);
    const card = cards.at(-1);
    if (head) {
      cards.push({ number: Number(head[1]), stage: head[2]!, title: head[3]!, fields: {} });
      continue;
    }
    const field = /^ {2}([a-z]+): (.*)$/.exec(line);
    if (field && card) card.fields[field[1]!] = field[2]!;
  }
  return cards;
}

// The candidate block ends at its last card field; a `+N more` line closes it too.
const CARD_LINE = /^- ticket T-\d+ \(|^ {2}[a-z]+: |^candidate tickets \(|^\+(\d+) more candidate/;

for (const [index, entry] of entries.entries()) {
  if (entry.record.kind !== "pivot.trigger") continue;
  const user = entry.record.model?.find((message) => message.role === "user");
  if (user === undefined || typeof user.content !== "string") continue;
  const text = user.content;
  const cards = cardsOf(text);
  if (cards.length === 0) continue;

  const lines = text.split("\n");
  let last = -1;
  lines.forEach((line, at) => {
    if (CARD_LINE.test(line)) last = at;
  });
  const say = lines.slice(last + 1).join("\n").trim();

  const did: { name: string; args: unknown }[] = [];
  for (let next = index + 1; next < entries.length && entries[next]!.record.kind !== "pivot.trigger"; next++) {
    for (const message of entries[next]!.record.model ?? []) {
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
      for (const part of message.content as { type: string; name?: string; arguments?: unknown }[]) {
        if (part.type === "toolCall" && part.name !== undefined) did.push({ name: part.name, args: part.arguments });
      }
    }
  }

  console.log(
    JSON.stringify({
      entry: entry.id,
      source: /^\[trigger ([^\]:]+):/.exec(text)?.[1] ?? "unknown",
      thread: /in thread (\S+)/.exec(text)?.[1] ?? null,
      cards: cards.map((card) => ({
        number: card.number,
        stage: card.stage,
        title: card.title,
        goal: goalByNumber.get(card.number) ?? "",
        via: card.fields.via ?? "",
        latest: card.fields.latest ?? "",
        delivery: card.fields.delivery ?? "",
      })),
      say,
      did: did.filter((call) => ["deliver", "create_ticket", "reply", "stop_ticket"].includes(call.name)),
    }),
  );
}
