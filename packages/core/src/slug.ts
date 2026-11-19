// The readable half of a Ticket's display id (`<slug>-<ticketId>`). The id stays the key: a slug is worked out once, when
// the Ticket is created, and stored on its record, so a later title edit can never rename a Ticket that a person, a
// message or a report already names. Nothing else reads this module's output as a key: documents, tasks, Receipts,
// Thread keys and work directories all take `ticketId` (`docs/architecture/overview.md`).
//
// The title itself is the person's language and names the messenger's thread; the slug is English, so an id reads the same
// wherever a person writes from. Only a model can put a Korean title into English, so the Main Session passes the English
// name back as `slug` and the rules below turn it into the id's words: a Hangul title is never romanized into
// `seuredeu-jemok`, which is not English and reads as noise to everyone.
import { titleOf } from "./messages.ts";
import type { TicketInput } from "./ticket-types.ts";

/** How many words of the English name a slug keeps: the first two that carry meaning, so a display id stays short enough to read at a glance. */
export const SLUG_WORDS_MAX = 2;

/** Longest slug kept, so a display id is at most 40 + 1 + 16 characters even when a single word is very long. */
export const SLUG_MAX = 40;

// Words that name nothing: articles, prepositions and politeness. The list stays short on purpose. Dropping a word nobody
// would search for makes the slug say more; dropping a content word would name the Ticket wrongly, so only words that never
// name anything are here.
const STOPWORDS: ReadonlySet<string> = new Set([
  "the", "a", "an", "of", "for", "in", "on", "at", "to", "and", "or", "but", "with", "from", "by", "into", "about",
  "is", "are", "be", "do", "does", "can", "could", "would", "should", "please", "just", "some", "any", "this", "that",
  "these", "those", "it", "its", "i", "me", "my", "we", "you", "your", "then", "so",
]);

// The few Latin letters NFKD leaves alone, folded to ASCII so a European title keeps a slug.
const LIGATURES: Record<string, string> = { "ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "đ": "d", "ð": "d", "þ": "th", "ł": "l", "ı": "i" };

/** The Latin letters of one word: an accented letter loses its accent (`Café` gives `cafe`), and a character with no Latin letter behind it (an emoji, a Hangul syllable) is dropped. */
function latinOf(word: string): string {
  let latin = "";
  for (const character of word.toLowerCase()) {
    const ligature = LIGATURES[character];
    if (ligature !== undefined) {
      latin += ligature;
      continue;
    }
    const folded = character.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    if (folded.length === 1 && /[a-z0-9]/.test(folded)) latin += folded;
  }
  return latin;
}

/**
 * The slug of English words: lowercase ASCII kebab-case, at most `SLUG_WORDS_MAX` words. Words that name nothing are
 * skipped, so the slug says what the work is rather than how the request was phrased (`Fix the bug in the login form`
 * gives `fix-bug`). A slug still longer than `SLUG_MAX` (one very long word) is cut to it, without a trailing dash. Text
 * with no Latin letters (Hangul, Chinese, emoji) gives `""` instead of a guess: that Ticket is shown by its id alone.
 */
export function slugOf(text: string): string {
  const words: string[] = [];
  for (const word of text.split(/[^\p{L}\p{N}]+/u)) {
    if (word === "" || STOPWORDS.has(word.toLowerCase())) continue;
    const latin = latinOf(word);
    if (latin === "") continue;
    words.push(latin);
    if (words.length === SLUG_WORDS_MAX) break;
  }
  const slug = words.join("-");
  return slug.length <= SLUG_MAX ? slug : slug.slice(0, SLUG_MAX).replace(/-+$/, "");
}

/**
 * The slug a new Ticket gets: the English `slug` the Main Session passed (its translation of the title), sanitized by the
 * rules above, and otherwise the title's own words. Only a model can translate, so a Korean title with no `slug` has no
 * English to take a name from and leaves `""`: the Ticket is then shown by its id alone.
 */
export function slugFor(title: string, english: string | undefined): string {
  const given = english === undefined ? "" : slugOf(english);
  return given === "" ? slugOf(title) : given;
}

// The rules a Ticket created before slugs were stored is read with. Such a record has no slug on it and derives one from
// its brief (slugOfTicket), so keeping the old rules here keeps the id it was shown then: changing how a new slug is made
// must never rename an old Ticket.
function storedlessSlugOf(title: string): string {
  const words = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[ßæœøđðþłı]/g, (letter) => LIGATURES[letter] ?? letter)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .filter((word) => word !== "")
    .slice(0, SLUG_WORDS_MAX);
  const slug = words.join("-");
  return slug.length <= SLUG_MAX ? slug : slug.slice(0, SLUG_MAX).replace(/-+$/, "");
}

/** The slug a Ticket record carries. Records written before slugs existed have none: theirs is derived from `brief`, which never changes, so it is just as stable. */
export function slugOfTicket(input: Pick<TicketInput, "brief"> & { readonly slug?: string }): string {
  return input.slug ?? storedlessSlugOf(titleOf(input.brief));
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
