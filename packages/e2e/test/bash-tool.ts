// `bash` is an agent entry (@pivot/coding-tools), so an e2e child wires it the way main.ts does: the entry's facet hands
// its Durable extension to the registry, and the built-in Executor's profile names it before its own bundle.
import { defineAgentFacet } from "@pivot/extension-api/chord";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { pivotExtension } from "@pivot/coding-tools";
import type { NamedFacet } from "@pivot/host";

export function bashEntry(agentHome: string): { readonly facet: NamedFacet; readonly agentExtensions: readonly string[] } {
  const durable = pivotExtension.create({ tool: "bash", scope: "executor" }, createFakeHostServices({ agentHome })).agent!.durable;
  return { facet: { name: "@pivot/coding-tools__tool-bash", facet: defineAgentFacet(durable) }, agentExtensions: [durable.name] };
}

// Any of the package's tools, the same way: an e2e child that needs codemode or read installs that entry beside bash.
export function codingToolEntry(tool: "bash" | "read" | "write" | "edit" | "codemode", agentHome: string): { readonly facet: NamedFacet; readonly name: string } {
  const durable = pivotExtension.create({ tool, scope: "executor" }, createFakeHostServices({ agentHome })).agent!.durable;
  return { facet: { name: `@pivot/coding-tools__tool-${tool}`, facet: defineAgentFacet(durable) }, name: durable.name };
}
