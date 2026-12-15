// Consumers supply presentation. Only public roles, levels and ordered text cross the boundary.
import { pinViews, type ViewTerm } from "./browser.ts";

/** Browser and messenger caps. The Host contract test checks these against Core and HTTP bounds. */
export const VIEW_LIMITS = { bytes: 64 * 1024, components: 128, depth: 8, dataNodes: 2_000, id: 200, text: 100_000, body: 104_096 } as const;

// A written word folds case and composition before the lookup, so every language's spelling reaches its term.
const fold = (word: string) => word.normalize("NFC").toLowerCase();

/** Pin public vocabulary for one render. The consumer decides how to present leaves and ordered children. */
export function viewRenderer<T>(catalogs: unknown, draw: (term: ViewTerm, content: string | T[], id: string) => T) {
  const pinned = pinViews(VIEW_LIMITS, catalogs);
  const markers = new Map<string, { catalogId: string; key: string } | null>();
  for (const catalog of pinned.catalogs) {
    for (const term of catalog.terms) {
      if (term.role !== "prose" || !term.level) continue;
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
    if (!markers.size || !text.includes("{{")) return [text];
    const parts: (T | string)[] = [];
    let start = 0;
    for (const match of text.matchAll(/(?<!\{)\{\{([\p{L}\p{M}\p{N} -]{1,200})\}\}(?!\})/gu)) {
      const [raw, word] = match;
      const marker = markers.get(fold(word));
      if (!marker) continue;
      const id = String(match.index);
      parts.push(text.slice(start, match.index), render({ version: "view/1", catalogId: marker.catalogId, root: id,
        nodes: [{ id, term: marker.key, text: word }], fallbackText: raw }, raw));
      start = match.index + raw.length;
    }
    return [...parts, text.slice(start)];
  }
  return { render, prose };
}
