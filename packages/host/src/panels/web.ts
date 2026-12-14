// Bind reviewed Console code to the active view declarations and the published script.
import type { Slot } from "@pivot/extension-api/browser";
import type { Composed } from "../compose.ts";
import { assetOf, readAsset } from "../server/assets.ts";
import type { EntriesPanel } from "./entries-panel.ts";

/** Advertise the installed generation only. The settings file can already describe the next one. */
export function withWeb(entries: EntriesPanel, dir: string, installed: readonly { entryId: string; packageName: string }[], views: Composed["views"]): EntriesPanel {
  const active = new Map<string, { packageName: string; slots: readonly Slot[] }>();
  for (const { entryId, packageName } of installed) {
    const slots = views.get(entryId)?.slots;
    if (slots?.length) active.set(entryId, { packageName, slots });
  }
  if (!active.size) return entries;
  return { ...entries, async list() {
    const rows = await entries.list();
    const asset = assetOf("app.js");
    if (!asset) return rows;
    const app = await readAsset(dir, asset).catch(() => undefined);
    if (typeof app?.headers.etag !== "string") return rows;
    const digest = app.headers.etag.slice(1, -1);
    return rows.map(row => {
      const owner = active.get(row.id);
      if (!owner || !row.enabled || row.package !== owner.packageName) return row;
      return { ...row, web: { digest, slots: owner.slots } };
    });
  } };
}
