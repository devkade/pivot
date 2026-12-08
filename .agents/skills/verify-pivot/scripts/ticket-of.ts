#!/usr/bin/env node
// The Ticket a thread started, read from `pnpm --filter @pivot/host run status`: the display id on the line above `start discord:<thread>`.
// Pivot posts no fixed line when a Ticket opens (Main's own reply is the first message, in its own words), so the id comes
// from Pivot's state, never from matching words in the thread.
//   pnpm --filter @pivot/host run status | node ticket-of.ts <thread-id>
// Prints `<16 hex>` and exits 0, or exits 1 when no Ticket started in that thread yet.
import { fileURLToPath } from "node:url";

// `status` prints each Ticket as `  <slug>-<16 hex>  <stage>/<status>  "<title>"`, then `    start <thread>; ...`.
export function ticketOf(statusText: string, threadId: string): string | undefined {
  const lines = statusText.split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.startsWith(`    start discord:${threadId};`)) continue;
    const id = /^ {2}(?:[a-z0-9-]+-)?([0-9a-f]{16}) {2}/.exec(lines[index - 1] ?? "")?.[1];
    if (id !== undefined) return id;
  }
  return undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const thread = process.argv[2];
  if (!thread) {
    console.error("usage: pnpm --filter @pivot/host run status | node ticket-of.ts <thread-id>");
    process.exit(2);
  }
  let text = "";
  process.stdin.on("data", (chunk) => (text += chunk)).on("end", () => {
    const id = ticketOf(text, thread);
    if (id === undefined) process.exit(1);
    console.log(id);
  });
}
