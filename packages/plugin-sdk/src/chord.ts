// The two Chord v2 registries every Pivot plugin facet contributes to (S0 E6). Tokens are identified by name and version,
// so core and plugins share these definitions from here. The core serves them (compose is core code); plugins only
// contribute. Kept apart from index.ts so code that needs only the types never loads Chord.
import { defineFacet, defineRegistry } from "@earendil-works/chord/next";
import type { Extension, RegistrySnapshot } from "@earendil-works/pi-durable";
import { contributePivotPlugin, type PivotPlugin, type PivotPluginContribution } from "./plugin.ts";

export type PivotPluginTable = ReadonlyMap<string, { readonly plugin: string; readonly value: PivotPlugin }>;

// Plugins contribute { name: plugin }; the core reads a name -> plugin map.
export const PivotPlugins = defineRegistry<PivotPluginContribution, PivotPluginTable>("pivot.plugins", { version: 1 });

// Plugins contribute one Durable extension (tools, prompt sections); the Main Session's Harness reads the composed
// snapshot through registryReader. Pivot never mixes this with the root @earendil-works/chord API (S0 E6).
export const DurableExtensions = defineRegistry<Extension, RegistrySnapshot>("pivot.durable.extensions", { version: 1 });

// The facet a plugin package exports as its default: registers the plugin by name and, when given, its Durable extension.
export function definePivotPluginFacet(plugin: PivotPlugin, options: { readonly durable?: Extension } = {}) {
  const contribution = contributePivotPlugin(plugin);
  return defineFacet((_host, self) => {
    self.contribute(PivotPlugins, contribution);
    if (options.durable) self.contribute(DurableExtensions, options.durable);
  });
}
