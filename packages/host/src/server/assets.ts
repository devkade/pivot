import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ACTIVE_PAGE, pageApi } from "../console-page.ts";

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
  readonly version?: string;
  readonly name: string;
  readonly contentType: string;
}

export function assetOf(name: string): Asset | undefined {
  const version = /^([a-f0-9]{64})\//.exec(name)?.[1];
  const file = version ? name.slice(version.length + 1) : name;
  return Object.hasOwn(STATIC_FILES, file) ? { name: file, contentType: STATIC_FILES[file]!, ...(version && { version }) } : undefined;
}

/** The newest contract. Keep supporting v1 reads and writes while older tabs can still be open. */
export const CONSOLE_API = 1;

/** Resolve one snapshot before reading any of its files. Only fixed URLs follow publication. */
export async function readAsset(dir: string, asset: Asset, validator?: string) {
  const version = asset.version ?? await readFile(join(dir, ACTIVE_PAGE), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (version !== undefined && !/^[a-f0-9]{64}$/.test(version)) throw new Error("invalid Console version");
  const root = version ? join(dir, `.page-${version}`) : dir;
  let body = await readFile(join(root, asset.name));
  const entry = asset.name === "index.html";
  const headers: Record<string, string> = {};
  if (entry || asset.name === "app.js") {
    const html = entry ? body.toString() : await readFile(join(root, "index.html"), "utf8").catch((error) => {
      if (version) throw error;
      return "";
    });
    const [min, max] = pageApi(html);
    const api = Math.min(max, CONSOLE_API);
    if (api < min) throw new Error("incompatible Console API");
    const app = entry ? await readFile(join(root, "app.js")).catch((error) => {
      if (version) throw error;
    }) : body;
    if (app) {
      const tag = buildIdOf(app);
      if (entry) {
        const prefix = version ? `/${version}` : "";
        body = Buffer.from(html.replace('src="/app.js"', `src="${prefix}/app.js?v=${tag}"`)
          .replace('href="/app.css"', `href="${prefix}/app.css"`).replace('href="/manifest.webmanifest"', `href="${prefix}/manifest.webmanifest"`));
      } else if (!asset.version && version) {
        headers["x-pivot-page"] = `${version}.${tag}`;
        headers["x-pivot-api"] = `${api}/${min}-${max}`;
      }
    }
  }
  const reply = assetReply(asset, body, validator);
  if (asset.version) headers["cache-control"] = "private, max-age=31536000, immutable";
  return { ...reply, headers: { ...reply.headers, ...headers } };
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
