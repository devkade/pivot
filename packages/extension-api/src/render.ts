// Consumers supply presentation. Only public roles, levels and ordered text cross the boundary.
import { pinViews, type ViewTerm } from "./browser.ts";
import { EMPHASIS_MARKER, parseEmphasisMarker, type EmphasisLevel } from "./emphasis.ts";

/** Browser and messenger caps. The Host contract test checks these against Core and HTTP bounds. */
export const VIEW_LIMITS = { bytes: 64 * 1024, components: 128, depth: 8, dataNodes: 2_000, id: 200, text: 100_000, body: 104_096 } as const;

// A written word folds case and composition before the lookup, so every language's spelling reaches its term.
const fold = (word: string) => word.normalize("NFC").toLowerCase();

/** Pin public vocabulary for one render. The consumer decides how to present leaves and ordered children. */
export function viewRenderer<T>(catalogs: unknown, draw: (term: ViewTerm, content: string | T[], id: string) => T) {
  const pinned = pinViews(VIEW_LIMITS, catalogs);
  const markers = new Map<string, { catalogId: string; key: string } | null>();
  // A leveled word needs only one prose term of its level to be drawn at that level; the label itself is any language.
  const carriers = new Map<EmphasisLevel, { catalogId: string; key: string }>();
  for (const catalog of pinned.catalogs) {
    for (const term of catalog.terms) {
      if (term.role !== "prose" || !term.level) continue;
      if (!carriers.has(term.level)) carriers.set(term.level, { catalogId: catalog.id, key: term.key });
      for (const word of [term.key.replaceAll("_", " "), ...(term.aliases ?? [])]) {
        const name = fold(word);
        markers.set(name, markers.has(name) ? null : { catalogId: catalog.id, key: term.key });
      }
    }
  }

  function render(value: unknown, original: string): T | string {
    const result = pinned.read(value, original);
    if ("fallbackText" in result) return original;
    const { view, catalog } = result;
    const terms = new Map(catalog.terms.map(term => [term.key, term]));
    const nodes = new Map(view.nodes.map(node => [node.id, node]));
    function visit(id: string): T {
      const node = nodes.get(id);
      const term = node && terms.get(node.term);
      if (!node || !term) throw new Error("unreachable after view validation");
      return draw(term, node.text ?? node.children.map(visit), id);
    }
    return visit(view.root);
  }

  // Only call on Markdown prose. Each marker is a transient single-leaf view, never a stored edit.
  function prose(text: string): (T | string)[] {
    if (!text.includes("{{")) return [text];
    const parts: (T | string)[] = [];
    let start = 0;
    for (const match of text.matchAll(EMPHASIS_MARKER)) {
      const [raw, body] = match;
      const marker = parseEmphasisMarker(body);
      const at = match.index;
      if (!marker) continue;
      if (marker.kind === "level") {
        const carrier = carriers.get(marker.level);
        if (!carrier) {
          // A leveled marker with a plain label falls back to that label unless a catalog can draw the level.
          if (marker.plain === undefined) continue;
          let end = at + raw.length;
          if (marker.plain === "" && text[end] === " ") end += 1;
          parts.push(text.slice(start, at), marker.plain);
          start = end;
          continue;
        }
        const id = String(at);
        parts.push(text.slice(start, at), render({ version: "view/1", catalogId: carrier.catalogId, root: id,
          nodes: [{ id, term: carrier.key, text: marker.label }], fallbackText: raw }, raw));
        start = at + raw.length;
        continue;
      }
      const word = markers.get(fold(marker.word));
      if (!word) continue;
      const id = String(at);
      parts.push(text.slice(start, at), render({ version: "view/1", catalogId: word.catalogId, root: id,
        nodes: [{ id, term: word.key, text: marker.word }], fallbackText: raw }, raw));
      start = at + raw.length;
    }
    return [...parts, text.slice(start)];
  }
  /** True when this catalog draws the marker body as a badge; a plain fallback or unknown word is not a marker. */
  function draws(body: string): boolean {
    const marker = parseEmphasisMarker(body);
    if (marker === undefined) return false;
    if (marker.kind === "level") return carriers.has(marker.level);
    return markers.get(fold(marker.word)) != null;
  }
  return { render, prose, hasLevel: (level: EmphasisLevel) => carriers.has(level), draws };
}

/**
 * What prose shows when no catalog draws it: every leveled marker with a plain label becomes that label, and a marker
 * whose label is empty takes the single space after it with it. Declared words and plain text stay as written.
 */
export function plainEmphasis(text: string): string {
  if (!text.includes("{{")) return text;
  let result = "";
  let start = 0;
  for (const match of text.matchAll(EMPHASIS_MARKER)) {
    const marker = parseEmphasisMarker(match[1]);
    if (marker?.kind !== "level" || marker.plain === undefined) continue;
    const at = match.index;
    result += text.slice(start, at) + marker.plain;
    let end = at + match[0].length;
    if (marker.plain === "" && text[end] === " ") end += 1;
    start = end;
  }
  return result + text.slice(start);
}
