import { createHash } from "node:crypto";

// An allowlist, never a path join of whatever was asked for: the page is these files and nothing else (`/server.ts` and
// `/../package.json` are 404, not reads). They are what `pnpm --filter @pivot/console run build` writes into
// `packages/console/dist/`, under the fixed names its Vite config gives them.
const STATIC_FILES: Readonly<Record<string, string>> = {
  "index.html": "text/html; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "push.js": "text/javascript; charset=utf-8",
  "manifest.webmanifest": "application/manifest+json",
  "diagram.js": "text/javascript; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
};

interface Asset {
  readonly name: string;
  readonly contentType: string;
}

export function assetOf(name: string): Asset | undefined {
  return Object.hasOwn(STATIC_FILES, name) ? { name, contentType: STATIC_FILES[name]! } : undefined;
}

/** An asset's build id: the digest its ETag names, which the page's own script URL carries as `/app.js?v=<id>`. */
export function buildIdOf(body: Buffer): string {
  return createHash("sha256").update(body).digest("base64url");
}

/**
 * The reply for a page file. `no-cache` is "revalidate every time", not "do not store": a fixed name must not be served
 * from a browser's memory after a build replaced it, and the ETag (a hash of the content) makes the revalidation a 304
 * while nothing changed.
 */
export function assetReply(asset: Asset, body: Buffer, ifNoneMatch: string | undefined): { status: 200 | 304; headers: Record<string, string | number>; body?: Buffer } {
  const etag = `"${buildIdOf(body)}"`;
  const headers = { "cache-control": "no-cache", etag };
  if (ifNoneMatch?.split(",").some((tag) => tag.trim() === etag)) return { status: 304, headers };
  return { status: 200, headers: { ...headers, "content-type": asset.contentType, "content-length": body.length }, body };
}
