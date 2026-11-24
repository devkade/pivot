// The name of the Thread Discord opens for a Ticket. The name is the Ticket's title as the Main Session wrote it, in the
// person's own language: nothing here folds it to ASCII, translates it or strips anything but whitespace. Discord takes a
// name of 1 to 100 characters, so a longer title is cut to fit without breaking a character apart: a Korean syllable is one
// UTF-16 unit and is never touched, but an emoji is two and a cut between them would be a name Discord refuses.

// Discord's own limit on a channel or thread name. It counts UTF-16 units, which is what `String.prototype.length` is.
export const THREAD_NAME_MAX = 100;

// What a title with no usable text becomes: a Thread still needs a name.
const FALLBACK_NAME = "Pivot";

// Grapheme clusters are the units a reader sees as one character: a base and its combining marks, an emoji and its
// modifiers. `Intl.Segmenter` is in every Node this package runs on (engines: >=24).
const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The thread name for a title: surrounding and repeated whitespace collapsed to one space (Discord's name limit counts
 * them, and a title from a line break is not two names), never empty, and cut to `THREAD_NAME_MAX` on a grapheme boundary.
 * A title that already fits comes back as it is, so a Korean, Japanese or emoji title reaches Discord unchanged.
 */
export function threadNameOf(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  if (flat === "") return FALLBACK_NAME;
  if (flat.length <= THREAD_NAME_MAX) return flat;
  let name = "";
  for (const { segment } of SEGMENTER.segment(flat)) {
    if (name.length + segment.length > THREAD_NAME_MAX) break;
    name += segment;
  }
  // One grapheme wider than the limit cannot happen with real text; if it ever does, keep its first code point so the
  // name is still valid rather than empty.
  return name === "" ? [...flat][0] ?? FALLBACK_NAME : name;
}
