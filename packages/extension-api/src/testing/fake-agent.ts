// An agent entry with nothing behind it: one tool that echoes its argument, bundled as a tool package would bundle it
// (`@pivot/tool-echo` builds `echo` under `pivot.tool.echo`). It is what `runAgentContract` is checked against.
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { AgentAPI } from "../agent-api.ts";
import type { AgentContractAdapter } from "./agent-contract.ts";

export interface FakeAgentOptions {
  readonly name?: string;
  readonly scope?: AgentAPI["scope"];
}

export function createFakeAgent(options: FakeAgentOptions = {}): AgentAPI {
  const name = options.name ?? "echo";
  const tool = defineTool({
    name,
    description: `Says back the text it is given (the ${name} tool of a fake agent entry).`,
    parameters: obj({ text: str({ description: "What to say back" }) }),
    async execute(args) {
      return { output: [{ type: "text", text: args.text }] };
    },
  });
  return { kind: "agent", scope: options.scope ?? "executor", durable: defineExtension({ name: `pivot.tool.${name}`, tools: [tool] }) };
}

export function createFakeAgentAdapter(options: FakeAgentOptions & { readonly fake?: AgentAPI } = {}): AgentContractAdapter {
  const name = options.name ?? "echo";
  return {
    extension: options.fake ?? createFakeAgent(options),
    packageName: `@pivot/tool-${name}`,
    second: () => createFakeAgent(options),
  };
}
