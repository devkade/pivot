// An allowlist, never a path join of whatever was asked for: the page is these files and nothing else. Moved as is
// from the console's server (`/server.ts` and `/../package.json` are 404, not reads).
const STATIC_FILES: Readonly<Record<string, string>> = {
  "index.html": "text/html; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "extensions.js": "text/javascript; charset=utf-8",
  "jobs.js": "text/javascript; charset=utf-8",
  "markdown.js": "text/javascript; charset=utf-8",
  "model.js": "text/javascript; charset=utf-8",
  "models.js": "text/javascript; charset=utf-8",
  "shortcuts.js": "text/javascript; charset=utf-8",
  "tools.js": "text/javascript; charset=utf-8",
  "transcript.js": "text/javascript; charset=utf-8",
  "view-url.js": "text/javascript; charset=utf-8",
};

export interface Asset {
  readonly name: string;
  readonly contentType: string;
}

export function assetOf(name: string): Asset | undefined {
  return Object.hasOwn(STATIC_FILES, name) ? { name, contentType: STATIC_FILES[name]! } : undefined;
}
