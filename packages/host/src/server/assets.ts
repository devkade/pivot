// An allowlist, never a path join of whatever was asked for: the page is these files and nothing else (`/server.ts` and
// `/../package.json` are 404, not reads). They are what `npm run build -w @pivot/console` writes into
// `packages/console/dist/`, under the fixed names its Vite config gives them.
const STATIC_FILES: Readonly<Record<string, string>> = {
  "index.html": "text/html; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
};

export interface Asset {
  readonly name: string;
  readonly contentType: string;
}

export function assetOf(name: string): Asset | undefined {
  return Object.hasOwn(STATIC_FILES, name) ? { name, contentType: STATIC_FILES[name]! } : undefined;
}
