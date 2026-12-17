// Pivot's own emphasis on a Report: the status marker it adds when the writer omitted one. The levels, words and
// marker syntax are @pivot/extension-api's, the same the extension teaches; a Report's own facts carry the writer's
// markers and Pivot adds no emphasis to them.

export { statusEmphasisPrefix } from "@pivot/extension-api";

/** The language a Report's presented labels are written in, matching `present`'s own labels. */
export const reportKorean = (reportLanguage: string | undefined, text: string): boolean =>
  reportLanguage === "ko" || (!reportLanguage && /[가-힣]/.test(text));
