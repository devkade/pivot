import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createHost, type Facet, type Principal } from "@earendil-works/chord/next";
import { registryReader, type RegistryReader } from "@earendil-works/pi-durable";
import { DurableExtensions, PivotPlugins } from "@pivot/plugin-sdk/chord";

export interface NamedFacet {
  readonly name: string;
  readonly facet: Facet<Principal>;
}

export interface PivotRegistry {
  // What core.open takes. Requests resolve extensions from the current composed snapshot (hot reload, S0 E6).
  readonly registry: RegistryReader;
  // Hot reload: swaps the plugin facets for `plugins` (the core facet stays) and composes the plugin table again, so the
  // core sees the new objects before anything restarts them. A facet that fails keeps its previous version; that throws.
  reload(plugins: readonly NamedFacet[]): Promise<void>;
  close(): Promise<void>;
}

// Chord v2 host: loads the core facet and the plugin facets, then composes the two Pivot registries. Pivot code touches
// only the PivotPlugins and DurableExtensions tokens and registryReader (S0 rows 9 to 12); never the root Chord API.
export async function loadPivotRegistry(input: {
  readonly core: Facet<Principal>;
  readonly plugins: readonly NamedFacet[];
  readonly onError?: (error: unknown) => void;
}): Promise<PivotRegistry> {
  const ctx = BACKGROUND_CONTEXT;
  const host = createHost({ onError: (error) => input.onError?.(error) });
  const report = await host.load([{ name: "@pivot/core", facet: input.core }, ...input.plugins], ctx);
  if (report.failed.length > 0) {
    await host.close(ctx);
    throw new Error(`Facets failed to load: ${report.failed.map((f) => JSON.stringify(f)).join(", ")}`);
  }
  // The plugin table must be composed before core.open reads it.
  await host.registry(PivotPlugins, ctx);
  const durable = await host.registry(DurableExtensions, ctx);
  return {
    registry: registryReader(durable, ctx),
    async reload(plugins) {
      const report = await host.reload([{ name: "@pivot/core", facet: input.core }, ...plugins], ctx);
      // Chord composes a registry when it is read: read the table now, so the core's view is the new one.
      await host.registry(PivotPlugins, ctx);
      if (report.failed.length > 0) throw new Error(`Facets failed to reload: ${report.failed.map((f) => f.plugin).join(", ")}`);
    },
    close: () => host.close(ctx),
  };
}
