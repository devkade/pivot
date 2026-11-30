import type { DiscordMessageEvent } from "./transport.ts";

// Discord returns at most 100 messages per history request.
export const PAGE = 100;

// Reads a channel's history after `after`, a page at a time, up to `max` messages, handing each message to `visit` in
// order. It stops early when `read` answers undefined (the caller has given up on the channel) or `visit` answers
// false (the caller stopped taking messages). true: it stopped at `max` with full pages, so more may be left unread.
export async function readPagesAfter(
  read: (after: string, limit: number) => Promise<readonly DiscordMessageEvent[] | undefined>,
  after: string,
  max: number,
  visit: (message: DiscordMessageEvent) => boolean | Promise<boolean>,
): Promise<boolean> {
  for (let count = 0; count < max; ) {
    const limit = Math.min(PAGE, max - count);
    const page = await read(after, limit);
    if (page === undefined) return false;
    for (const message of page) {
      if (!(await visit(message))) return false;
      after = message.id;
    }
    count += page.length;
    if (page.length < limit) return false;
  }
  return true;
}
