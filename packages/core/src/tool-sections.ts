import { section, type PromptSection } from "@earendil-works/pi-durable";
import { readSections } from "./prompt-files.ts";

// pi-coding-agent 1.7.0's default prompt in Pivot's words, for Main and the built-in Executor alike: a preamble naming the
// role, a one-line snippet per coding tool and that tool's guidelines, for the tools the conversation is offered
// (prompts/coding-tools.md: a tool's first line is its snippet, the rest its guidelines). Pi's "Use bash for file
// operations like ls, rg, find" and its harness-docs section are left out: the first pulls file work back to the shell,
// the second describes pi, not Pivot.
const TEXT = readSections("coding-tools.md");
const textOf = (key: string): string => {
  const text = TEXT[key];
  if (text === undefined) throw new Error(`coding-tools.md has no section "${key}"`);
  return text;
};
const PREAMBLES = { main: textOf("main-preamble"), executor: textOf("executor-preamble") } as const;
// In pi's order.
const TOOL_GUIDES = (["read", "bash", "edit", "write"] as const).map((name) => {
  const [snippet = "", ...guidelines] = textOf(name).split("\n");
  return { name, snippet, guidelines };
});

type ToolNames = { readonly agent: { readonly tools?: readonly { readonly name: string }[] } };
const offered = (input: ToolNames) => {
  const names = new Set((input.agent.tools ?? []).map((tool) => tool.name));
  return TOOL_GUIDES.filter(({ name }) => names.has(name));
};

/** The preamble for `role`, then the offered coding tools and their rules. */
export function toolSections(role: keyof typeof PREAMBLES): PromptSection[] {
  return [
    section("preamble", () => PREAMBLES[role], { tag: false }),
    section("tools", (input: ToolNames) => {
      const tools = offered(input);
      return tools.length === 0 ? undefined : tools.map(({ name, snippet }) => `- ${name}: ${snippet}`).join("\n");
    }),
    section("rules", (input: ToolNames) => {
      const rules = offered(input).flatMap(({ guidelines }) => guidelines);
      return rules.length === 0 ? undefined : rules.map((rule) => `- ${rule}`).join("\n");
    }),
  ];
}
