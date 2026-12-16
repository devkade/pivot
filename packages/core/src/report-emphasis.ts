// Pivot's own emphasis on a structured Report: the status, observation, limits and decision it adds itself when the
// writer omitted markers. The levels, words and marker syntax are @pivot/extension-api's, the same the extension teaches.
import { emphasisMarker, type EmphasisFact } from "@pivot/extension-api";

export { statusEmphasisPrefix } from "@pivot/extension-api";

/** The two word sets every surface lists for a structured fact; another language reads the English words. */
export type FactLanguage = "ko" | "en";

/** The language a Report's presented labels are written in, matching `present`'s own labels. */
export const reportKorean = (reportLanguage: string | undefined, text: string): boolean =>
  reportLanguage === "ko" || (!reportLanguage && /[가-힣]/.test(text));

/** The word set a fact writes in: Korean or English. */
export const factLanguage = (korean: boolean): FactLanguage => (korean ? "ko" : "en");

/** A field the writer already marked for itself; Pivot then leaves that fact's emphasis to the writer. */
export const hasEmphasisMarker = (text: string): boolean => /(?<!\{)\{\{[^{}]+\}\}(?!\})/.test(text);

/** A structured fact's marker, with the plain label the surface shows when no catalog draws it. */
export const factMarker = (fact: EmphasisFact, korean: boolean, plain?: string): string =>
  emphasisMarker(fact, factLanguage(korean), plain);
