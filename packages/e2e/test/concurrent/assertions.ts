import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { askMessage, type AskSpec, type Loaded } from "../recovery/assertions.ts";

export function ticketOf(ctx: Loaded, ask: AskSpec) {
  const threadId = askMessage(ctx, ask).id;
  const ticket = ctx.result.tickets.find((t) => t.startThread === `discord:${threadId}`);
  assert.ok(ticket, `a Ticket started in the thread of ${ask.file}`);
  return { ticket, threadId };
}

// Each ask's file sits in its own Ticket's work directory with its own content.
export function assertWorkFiles(ctx: Loaded, asks: readonly AskSpec[]): void {
  const dirs = new Set<string>();
  for (const ask of asks) {
    const { ticket } = ticketOf(ctx, ask);
    dirs.add(ticket.ticketId);
    assert.equal(readFileSync(join(ctx.dir, "work", ticket.ticketId, ask.file), "utf8"), ask.content, `${ask.file} in its own work directory`);
  }
  assert.equal(dirs.size, asks.length, "one work directory per Ticket");
}
