// The language of the fixed notices a person reads in a Thread (`config.json` `language`, next to `timeZone`). Only text a
// person reads follows it: every card and notice the Main Session and the Executors read stays English, because those are
// instructions to a model and one language is what its measured prompt is written in.

export const DEFAULT_LANGUAGE = "en";

/**
 * The base language of a BCP 47 tag: `ko`, `ko-KR` and `ko_KR` all give `ko`. A tag with no subtag reads as itself, so an
 * unexpected value still names something a lookup can miss and fall back from.
 */
export function baseLanguageOf(tag: string): string {
  return tag.trim().toLowerCase().split(/[-_]/)[0] ?? "";
}
