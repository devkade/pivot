// The agent slot's contract (issue 08): what the host may assume of any entry that provides `agent`. The bundle is a
// Durable extension, so these cases install it the way the host does and check the promises the host's own refusals
// rest on: one scope, names contributed once, and a tool package named after its tool (structure 13's answer).
import assert from "node:assert/strict";
import { createRegistry } from "@earendil-works/pi-durable";
import { REPLY_POLICY_NAME } from "../reply-policy.ts";
import type { AgentAPI } from "../agent-api.ts";
import { registerContract, type ContractCase } from "./contract.ts";

export interface AgentContractAdapter {
  readonly extension: AgentAPI;
  // The workspace package the entry comes from, when it has one. `@pivot/tool-<name>` promises the tool `<name>`.
  readonly packageName?: string;
  // A second instance, as a second settings entry of the same package: the host refuses it because the names collide.
  second?(): AgentAPI | Promise<AgentAPI>;
  dispose?(): Promise<void> | void;
}

export type MakeAgentAdapter = () => AgentContractAdapter | Promise<AgentContractAdapter>;

const TOOL_PACKAGE = /^@pivot\/tool-(.+)$/;

// The same list the host refuses a collision on (packages/host/src/agent-entries.ts).
function contributedNames(agent: AgentAPI): readonly string[] {
  const { durable } = agent;
  return [
    ...(durable.tools ?? []).map((tool) => `tool ${tool.name}`),
    ...(durable.tasks ?? []).map((task) => `task ${task.definition.name}`),
    ...(durable.sections ?? []).map((section) => `prompt section ${section.key}`),
    `extension ${durable.name}`,
  ];
}

async function inAdapter(
  makeAdapter: MakeAgentAdapter,
  body: (adapter: AgentContractAdapter) => Promise<void | { readonly skip: string }>,
): Promise<void | { readonly skip: string }> {
  const adapter = await makeAdapter();
  try {
    return await body(adapter);
  } finally {
    await adapter.dispose?.();
  }
}

export function agentContractCases(makeAdapter: MakeAgentAdapter): readonly ContractCase[] {
  return [
    {
      name: "joins one bundle, or both, and never neither",
      run: () =>
        inAdapter(makeAdapter, async ({ extension }) => {
          assert.equal(extension.kind, "agent");
          assert.ok(["main", "executor", "both"].includes(extension.scope), `scope is main, executor or both, not "${extension.scope}"`);
        }),
    },
    {
      name: "its Durable extension installs and publishes what it declares",
      run: () =>
        inAdapter(makeAdapter, async ({ extension }) => {
          const { durable } = extension;
          assert.equal(typeof durable.name, "string");
          assert.ok(durable.name.trim() !== "", "a bundle the host selects by name needs one");
          const contributions = (durable.tools ?? []).length + (durable.sections ?? []).length + (durable.tasks ?? []).length + (durable.hooks ?? []).length;
          if (durable.replyPolicy !== undefined) {
            assert.equal(typeof durable.replyPolicy, "function");
            assert.equal(durable.name, REPLY_POLICY_NAME);
            assert.equal(extension.scope, "main");
            assert.equal(contributions, 0, "the reply policy needs no other capabilities");
          } else {
            assert.ok(contributions > 0, `${durable.name} contributes nothing to its bundle`);
          }
          const registry = createRegistry();
          registry.install(durable);
          const snapshot = registry.snapshot();
          assert.equal(snapshot.extension(durable.name), durable, "the registry did not publish the bundle under its name");
          const installedTools = snapshot
            .tools()
            .filter((entry) => entry.extension.name === durable.name)
            .map((entry) => entry.tool.name);
          assert.deepEqual(installedTools, (durable.tools ?? []).map((tool) => tool.name));
          for (const tool of durable.tools ?? []) {
            assert.ok(tool.name.length > 0 && typeof tool.description === "string", `tool ${tool.name} needs a description a model reads`);
            assert.equal(typeof tool.execute, "function");
          }
        }),
    },
    {
      name: "a tool package builds the one tool its name promises",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, packageName }) => {
          const tool = packageName === undefined ? null : TOOL_PACKAGE.exec(packageName);
          if (!tool) return { skip: "not a @pivot/tool-<name> package" };
          const name = tool[1]!;
          assert.deepEqual((extension.durable.tools ?? []).map((t) => t.name), [name], `${packageName} builds the tool "${name}" and nothing else`);
          assert.equal(extension.durable.name, `pivot.tool.${name}`, "a tool package installs under pivot.tool.<name>");
        }),
    },
    {
      name: "contributes every name once, so a collision can only come from another entry",
      run: () =>
        inAdapter(makeAdapter, async ({ extension }) => {
          const names = contributedNames(extension);
          assert.equal(new Set(names).size, names.length, `the bundle names something twice: ${names.join(", ")}`);
        }),
    },
    {
      name: "a second entry of the same package contributes the same names, which the host refuses",
      run: () =>
        inAdapter(makeAdapter, async (adapter) => {
          if (!adapter.second) return { skip: "adapter builds no second instance" };
          const second = await adapter.second();
          assert.deepEqual(contributedNames(second), contributedNames(adapter.extension));
          assert.equal(second.scope, adapter.extension.scope);
        }),
    },
    {
      name: "a subagent is declared only inside an Executor, with tools and a turn count",
      run: () =>
        inAdapter(makeAdapter, async ({ extension }) => {
          const subagents = extension.subagents ?? [];
          if (subagents.length === 0) return { skip: "no subagents" };
          assert.equal(extension.scope, "executor", "a subagent lives inside an Executor conversation");
          for (const subagent of subagents) {
            assert.ok(subagent.name.length > 0 && subagent.description.length > 0);
            assert.ok(subagent.tools.length > 0, `subagent ${subagent.name} may call no tool`);
            assert.ok(Number.isInteger(subagent.maxTurns) && subagent.maxTurns > 0, `subagent ${subagent.name} bounds its rounds by a count`);
          }
        }),
    },
  ];
}

export function runAgentContract(makeAdapter: MakeAgentAdapter, name = "agent contract"): void {
  registerContract(name, agentContractCases(makeAdapter));
}
