// The build this module belongs to: the host names the page's bundle on its script URL (`/app.js?v=<digest>`), so a
// module inside it reads the id from its own URL. Anything else - a source module of a test - has none.

export function buildOfModuleUrl(url: string): string | undefined {
  const parsed = new URL(url);
  return parsed.pathname.endsWith("/app.js") ? (parsed.searchParams.get("v") ?? undefined) : undefined;
}
