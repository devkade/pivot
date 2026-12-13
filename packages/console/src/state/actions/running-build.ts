// The build this module belongs to: the host names the page's bundle on its script URL (`/app.js?v=<digest>`), so a
// module inside it reads the id from its own URL. Anything else - a source module of a test - has none.

export function buildOfModuleUrl(url: string): string | undefined {
  const parsed = new URL(url);
  if (!parsed.pathname.endsWith("/app.js")) return undefined;
  const tag = parsed.searchParams.get("v");
  const version = /^\/([a-f0-9]{64})\/app\.js$/.exec(parsed.pathname)?.[1];
  return version && tag ? `${version}.${tag}` : tag ?? undefined;
}
