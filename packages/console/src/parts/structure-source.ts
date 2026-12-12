import type { GraphEdge, GraphNode } from "../state/types.ts";

// Decimal entities keep stored labels literal in Mermaid syntax, including its own entity escape character (#).
const label = (value: string): string => value.replace(/[&#"<>|`%\r\n\\]/g, (char) => `#${char.codePointAt(0)};`);

type Graph = { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] };

/** Preserve the stored graph's readable edge-list view, not the renderer's positional identifiers. */
export function structureText(picture: Graph): string {
  const labels = new Map(picture.nodes.map((node) => [node.id, node.label]));
  return picture.edges.map((edge) => `${labels.get(edge.from) ?? edge.from} → ${labels.get(edge.to) ?? edge.to}${edge.label === undefined ? "" : `: ${edge.label}`}`).join("\n") || picture.nodes.map((node) => node.label).join("\n");
}

/** Read-only migration: identifiers come from positions, never from stored labels or node IDs. */
export function structureSource(picture: Graph): string {
  const ids = new Map(picture.nodes.map((node, index) => [node.id, `n${index}`]));
  const lines = ["flowchart TB"];
  const groups = [...new Set(picture.nodes.flatMap((node) => node.group === undefined ? [] : [node.group]))];
  const nodeLine = (node: GraphNode): string => `  ${ids.get(node.id)}["${label(node.label)}"]`;
  for (const node of picture.nodes) if (node.group === undefined) lines.push(nodeLine(node));
  for (const [index, group] of groups.entries()) {
    lines.push(`  subgraph g${index}["${label(group)}"]`);
    for (const node of picture.nodes) if (node.group === group) lines.push(nodeLine(node));
    lines.push("  end");
  }
  for (const edge of picture.edges) lines.push(`  ${ids.get(edge.from)} -->${edge.label === undefined ? "" : `|"${label(edge.label)}"|`} ${ids.get(edge.to)}`);
  return lines.join("\n");
}
