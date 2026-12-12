#!/usr/bin/env node
// The pull request body shape the reviewer reads first, held by `.github/workflows/pr-body.yml` instead of a rule line:
// `## Why`, then `## Behaviour` (a fenced `gherkin` block, or "no behaviour change"), then `## Design` (a fenced
// `mermaid` block, or for a docs-only change a fenced file tree), each with something written under it.
//
//   PR_BODY="$(gh pr view 1 --json body -q .body)" node scripts/check-pr-body.ts
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The sections a body must open with, in this order. */
export const REQUIRED: readonly string[] = ["Why", "Behaviour", "Design"];

/** What is wrong with a pull request body, one line per problem; empty when it passes. */
export function prBodyProblems(body: string): string[] {
  // Template comments are hints, not content.
  const text = body.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  const headings = [...text.matchAll(/^## +(.+?)\s*$/gm)].map((match) => ({ name: match[1]!, at: match.index }));
  const problems: string[] = [];
  const section = (name: string): string | undefined => {
    const index = headings.findIndex((heading) => heading.name === name);
    if (index < 0) return undefined;
    return text.slice(headings[index]!.at, headings[index + 1]?.at ?? text.length).replace(/^.*\n?/, "");
  };
  const order = REQUIRED.map((name) => headings.findIndex((heading) => heading.name === name));
  for (const [i, name] of REQUIRED.entries()) if (order[i]! < 0) problems.push(`missing \`## ${name}\``);
  if (order.every((at) => at >= 0) && !order.every((at, i) => i === 0 || at > order[i - 1]!)) problems.push(`sections out of order: ${REQUIRED.join(", ")}`);
  const why = section("Why");
  if (why !== undefined && why.trim() === "") problems.push("`## Why` is empty");
  const behaviour = section("Behaviour");
  if (behaviour !== undefined && !/```gherkin\n[\s\S]*?\b(?:Given|When)\b[\s\S]*?\bThen\b[\s\S]*?```/.test(behaviour) && !/no behaviou?r change/i.test(behaviour)) {
    problems.push('`## Behaviour` needs a fenced `gherkin` block with Given / When / Then, or "no behaviour change"');
  }
  const design = section("Design");
  const fences = [...(design ?? "").matchAll(/^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm)];
  const diagram = fences.some((match) => match[1] === "mermaid" && match[2]!.trim() !== "");
  const docsDesign = /no behaviou?r change/i.test(behaviour ?? "") && (
    fences.some((match) => match[1] !== "mermaid" && match[2]!.trim() !== "") ||
    /\bbefore:[ \t]*\S[\s\S]*\bafter:[ \t]*\S/i.test(design ?? "")
  );
  if (design !== undefined && !diagram && !docsDesign) {
    problems.push("`## Design` needs a fenced `mermaid` diagram (a docs-only change may use a fenced file tree or before/after text)");
  }
  return problems;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = prBodyProblems(process.env.PR_BODY ?? "");
  for (const problem of problems) console.error(`pr-body: ${problem}`);
  if (problems.length > 0) console.error("See .github/PULL_REQUEST_TEMPLATE.md for each section.");
  process.exit(problems.length > 0 ? 1 : 0);
}
