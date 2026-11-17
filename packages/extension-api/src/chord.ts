// The two Chord v2 registries every Pivot extension facet contributes to (S0 E6). Tokens are identified by name and version,
// so core and extensions share these definitions from here. The core serves them (compose is core code); extensions only
// contribute. Kept apart from index.ts so code that needs only the types never loads Chord.
import { defineFacet, defineRegistry } from "@earendil-works/chord/next";
import type { Extension, RegistrySnapshot } from "@earendil-works/pi-durable";
import { contributePivotExtension, type PivotExtension, type PivotExtensionContribution } from "./extension.ts";

export type PivotExtensionTable = ReadonlyMap<string, { readonly extension: string; readonly value: PivotExtension }>;

// Extensions contribute { name: extension }; the core reads a name -> extension map.
export const PivotExtensions = defineRegistry<PivotExtensionContribution, PivotExtensionTable>("pivot.extensions", { version: 1 });

// Extensions contribute one Durable extension (tools, prompt sections); the Main Session's Harness reads the composed
// snapshot through registryReader. Pivot never mixes this with the root @earendil-works/chord API (S0 E6).
export const DurableExtensions = defineRegistry<Extension, RegistrySnapshot>("pivot.durable.extensions", { version: 1 });

// An agent entry's facet: it fills no PivotExtensions slot (it is neither a messenger nor an Executor), so it only hands
// its Durable extension to the registry the Main Session and the Executor conversations read.
export function defineAgentFacet(durable: Extension) {
  return defineFacet((_host, self) => {
    self.contribute(DurableExtensions, durable);
  });
}

// The facet an extension package exports: registers the extension under its entry id and, when given, its Durable extension.
export function definePivotExtensionFacet(extension: PivotExtension, options: { readonly durable?: Extension; readonly entryId: string }) {
  const contribution = contributePivotExtension(extension, options.entryId);
  return defineFacet((_host, self) => {
    self.contribute(PivotExtensions, contribution);
    if (options.durable) self.contribute(DurableExtensions, options.durable);
  });
}
