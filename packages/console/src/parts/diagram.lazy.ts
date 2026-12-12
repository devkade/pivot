// The diagram renderer, loaded only when a Report carries a diagram. Rollup builds the module it names into a chunk of
// its own (`diagram.js`), so a page with no diagram never downloads Pele or the sanitizer.

/** Load the renderer on demand; a caller draws once it resolves. */
export function loadDiagramRenderer(): Promise<typeof import("./diagram.ts")> {
  return import("./diagram.ts");
}
