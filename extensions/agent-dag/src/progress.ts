import type { CriterionNode, Progress } from "@pivot/extension-api";

export function carryProgress(before: readonly CriterionNode[], after: readonly CriterionNode[], progress: Progress): Progress {
  const old = new Map(before.map((node) => [node.id, JSON.stringify(node)]));
  const stale = new Set(after.filter((node) => old.get(node.id) !== JSON.stringify(node)).map((node) => node.id));
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of after) {
      if (!stale.has(node.id) && (node.dependsOn ?? []).some((id) => stale.has(id))) {
        stale.add(node.id);
        grew = true;
      }
    }
  }
  const kept = new Set(after.map((node) => node.id));
  return Object.fromEntries(Object.entries(progress).filter(([id]) => kept.has(id) && !stale.has(id)));
}
