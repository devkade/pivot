// An allowlist, never a path join of whatever was asked for: the page is these files and nothing else. Moved as is
// from the console's server (`/server.ts` and `/../package.json` are 404, not reads).
const JS = "text/javascript; charset=utf-8";
const STATIC_FILES: Readonly<Record<string, string>> = {
  "index.html": "text/html; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
  "app.js": JS,
  // The three layers of the page (app.js): shared state, shared parts, and one shell per device.
  "state/actions.js": JS,
  "state/client.js": JS,
  "state/destination.js": JS,
  "state/frame.js": JS,
  "state/model.js": JS,
  "state/outcome.js": JS,
  "state/route.js": JS,
  "state/status.js": JS,
  "state/store.js": JS,
  "state/tabs.js": JS,
  "state/time.js": JS,
  "state/tools.js": JS,
  "parts/composer.js": JS,
  "parts/conversation.js": JS,
  "parts/extensions.js": JS,
  "parts/header.js": JS,
  "parts/icons.js": JS,
  "parts/jobs.js": JS,
  "parts/markdown.js": JS,
  "parts/models.js": JS,
  "parts/panels.js": JS,
  "parts/sheet.js": JS,
  "parts/shortcuts.js": JS,
  "parts/ticket-head.js": JS,
  "parts/tickets.js": JS,
  "parts/transcript.js": JS,
  "parts/usage.js": JS,
  "shells/desktop.js": JS,
  "shells/desktop-tabs.js": JS,
  "shells/phone.js": JS,
};

export interface Asset {
  readonly name: string;
  readonly contentType: string;
}

export function assetOf(name: string): Asset | undefined {
  return Object.hasOwn(STATIC_FILES, name) ? { name, contentType: STATIC_FILES[name]! } : undefined;
}
