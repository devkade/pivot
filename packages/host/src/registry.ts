import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createHost, type Facet, type Principal } from "@earendil-works/chord/next";
import { registryReader, type RegistryReader } from "@earendil-works/pi-durable";
import { DurableExtensions, PivotExtensions } from "@pivot/extension-api/chord";

export interface NamedFacet {
  readonly name: string;
  readonly facet: Facet<Principal>;
}

export interface PivotRegistry {
  // What core.open takes. Requests resolve extensions from the current composed snapshot (hot reload, S0 E6).
  readonly registry: RegistryReader;
  // Hot reload: swaps the extension facets for `extensions` (the core facet stays) and composes the extension table again, so the
  // core sees the new objects before anything restarts them. A facet that fails keeps its previous version; that throws.
  reload(extensions: readonly NamedFacet[]): Promise<void>;
  close(): Promise<void>;
}

// Chord v2 host: loads the core facet and the extension facets, then composes the two Pivot registries. Pivot code touches
// only the PivotExtensions and DurableExtensions tokens and registryReader (S0 rows 9 to 12); never the root Chord API.
export async function loadPivotRegistry(input: {
  readonly core: Facet<Principal>;
  readonly extensions: readonly NamedFacet[];
  readonly onError?: (error: unknown) => void;
}): Promise<PivotRegistry> {
  const ctx = BACKGROUND_CONTEXT;
  const host = createHost({ onError: (error) => input.onError?.(error) });
  const report = await host.load([{ name: "@pivot/core", facet: input.core }, ...input.extensions], ctx);
  if (report.failed.length > 0) {
    await host.close(ctx);
    throw new Error(`Facets failed to load: ${report.failed.map((f) => JSON.stringify(f)).join(", ")}`);
  }
  // The extension table must be composed before core.open reads it.
  await host.registry(PivotExtensions, ctx);
  const durable = await host.registry(DurableExtensions, ctx);
  return {
    registry: registryReader(durable, ctx),
    async reload(extensions) {
      const report = await host.reload([{ name: "@pivot/core", facet: input.core }, ...extensions], ctx);
      // Chord composes a registry when it is read: read the table now, so the core's view is the new one.
      await host.registry(PivotExtensions, ctx);
      // f.extension is Chord's own field on a failed facet.
      if (report.failed.length > 0) throw new Error(`Facets failed to reload: ${report.failed.map((f) => f.plugin).join(", ")}`);
    },
    close: () => host.close(ctx),
  };
}
