import type { DiscordMessageEvent } from "./transport.ts";

// Discord returns at most 100 messages per history request.
export const PAGE = 100;

// Reads up to `max` messages in order and returns the last ID accepted by `visit` (or the starting ID).
// A missing page or a rejected message stops the scan without advancing past it. `capped` means that the
// last page was full and there may be more unread messages.
export async function readPagesAfter(
  read: (after: string, limit: number) => Promise<readonly DiscordMessageEvent[] | undefined>,
  after: string,
  max: number,
  visit: (message: DiscordMessageEvent) => boolean | Promise<boolean>,
): Promise<{ after: string; capped: boolean }> {
  for (let count = 0; count < max; ) {
    const limit = Math.min(PAGE, max - count);
    const page = await read(after, limit);
    if (page === undefined) return { after, capped: false };
    for (const message of page) {
      if (!(await visit(message))) return { after, capped: false };
      after = message.id;
    }
    count += page.length;
    if (page.length < limit) return { after, capped: false };
  }
  return { after, capped: true };
}
