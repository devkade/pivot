// `bash` is an agent entry (@pivot/tool-bash), so an e2e child wires it the way main.ts does: the entry's facet hands
// its Durable extension to the registry, and the built-in Executor's profile names it before its own bundle.
import { defineAgentFacet } from "@pivot/extension-api/chord";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { pivotExtension } from "@pivot/tool-bash";
import type { NamedFacet } from "@pivot/host";

export function bashEntry(agentHome: string): { readonly facet: NamedFacet; readonly agentExtensions: readonly string[] } {
  const durable = pivotExtension.create({}, createFakeHostServices({ agentHome })).agent!.durable;
  return { facet: { name: "@pivot/tool-bash__agent", facet: defineAgentFacet(durable) }, agentExtensions: [durable.name] };
}
