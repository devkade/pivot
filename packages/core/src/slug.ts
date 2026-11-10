// The readable half of a Ticket's display id (`<slug>-<ticketId>`). The id stays the key: a slug is worked out once, when
// the Ticket is created, and stored on its record, so a later title edit can never rename a Ticket that a person, a
// message or a report already names. Nothing else reads this module's output as a key: documents, tasks, Receipts,
// Thread keys and work directories all take `ticketId` (`docs/architecture/overview.md`).
import { titleOf } from "./messages.ts";
import type { TicketInput } from "./ticket-types.ts";

/** Longest slug kept, so a display id is at most 40 + 1 + 16 characters. */
export const SLUG_MAX = 40;

// The few Latin letters NFKD leaves alone. They are folded to ASCII so a European title keeps a slug; anything further
// (Greek, Cyrillic, Hangul) is not transliterated: see below.
const LIGATURES: Record<string, string> = { "ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "đ": "d", "ð": "d", "þ": "th", "ł": "l", "ı": "i" };

/**
 * The slug of a title: lowercase ASCII kebab-case. Accents are folded (`Café` gives `cafe`), everything that is not ASCII
 * letter or digit becomes one dash, leading and trailing dashes go, and a slug longer than `SLUG_MAX` is cut at a dash.
 * A title with no ASCII letter or digit at all (Korean, Chinese, emoji) gives `""`: the Ticket is then shown by its id
 * alone. Transliterating would guess at a name and read worse than the id.
 */
export function slugOf(title: string): string {
  const folded = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[ßæœøđðþłı]/g, (letter) => LIGATURES[letter] ?? letter);
  const kebab = folded
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (kebab.length <= SLUG_MAX) return kebab;
  const cut = kebab.slice(0, SLUG_MAX);
  const lastDash = cut.lastIndexOf("-");
  return lastDash > 0 ? cut.slice(0, lastDash) : cut;
}

/** The slug a Ticket record carries. Records written before slugs existed have none: theirs is derived from `brief`, which never changes, so it is just as stable. */
export function slugOfTicket(input: Pick<TicketInput, "brief"> & { readonly slug?: string }): string {
  return input.slug ?? slugOf(titleOf(input.brief));
}

/** `<slug>-<ticketId>`, or the bare id when the title left no slug: one shape, always ending in the id. */
export function displayIdOf(ticketId: string, slug: string | undefined): string {
  return slug === undefined || slug === "" ? ticketId : `${slug}-${ticketId}`;
}

const SHOWN_ID = /^(?:.*-)?([0-9a-f]{16})$/;

/**
 * The Ticket id inside an id someone was shown: the bare 16-hex id, or `<slug>-<id>`. Anything else comes back unchanged,
 * so a typo still names itself in the `unknown_ticket` message. Every tool that takes a ticket id calls this first and
 * hands the core the bare id.
 */
export function ticketIdFrom(shown: string): string {
  const trimmed = shown.trim();
  return SHOWN_ID.exec(trimmed)?.[1] ?? trimmed;
}
