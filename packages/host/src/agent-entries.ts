// What the host does with the `agent` attach point: it reads the composed entries, refuses a name two entries both
// contribute, and hands the core the Durable extension names of each bundle (issue 08).
//
// Today's tools stay on with no line in the settings file because the host supplies these entries itself when the file
// names no entry with that id. The file wins whenever it does: `"tool-bash": {"package": "@pivot/coding-tools", "enabled":
// false}` is how one tool is switched off, and nothing else in the deployment changes.
import type { AgentAPI, AssignmentNote } from "@pivot/extension-api";
import { ConfigError } from "./config-error.ts";

export interface DefaultAgentEntry {
  readonly package: string;
  readonly settings: unknown;
}

// The entries a deployment has unless its settings file says otherwise. Each is a package the host imports by its
// specifier, exactly as it imports a configured one; the host never imports an extension package by name.
// The coding tools are one package with one entry per tool (`.scratch/agent-entries/issues/02`): the same tool serves
// Main and the Executor (`scope: "both"`), and `enabled: false` on one entry switches that tool off alone. An entry's id
// names its tool, so the settings carry only the scope they differ in.
//
// `@pivot/agent-subagent` is deliberately **not** in this table. A default entry is composed for every installation, and
// the standard for an agent entry that is off is that the prompt, the tools and their order are byte for byte unchanged
// (`agent-entries.test.ts`'s `BEFORE`). Adding it here changes that off state for everyone who never asked for a
// subagent, so it is turned on the way any entry is: one line in the settings file,
// `"subagent": { "package": "@pivot/agent-subagent" }`.
export const DEFAULT_AGENT_ENTRIES: Readonly<Record<string, DefaultAgentEntry>> = {
  "tool-bash": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  "tool-read": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  "tool-write": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  "tool-edit": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  "tool-codemode": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  skills: { package: "@pivot/agent-skills", settings: {} },
};

type ConfiguredEntries = Readonly<Record<string, { readonly package: string; readonly settings: unknown }>>;

// Settings entries as the loader will read them: the file's own, then every default entry the file did not name.
export function withDefaultAgentEntries<T extends ConfiguredEntries>(extensions: T): T {
  const merged: Record<string, { readonly package: string; readonly settings: unknown }> = { ...extensions };
  for (const [entryId, entry] of Object.entries(DEFAULT_AGENT_ENTRIES)) {
    if (merged[entryId] === undefined) merged[entryId] = entry;
  }
  return merged as T;
}

// True for an entry the host supplied itself. Its package specifier is host code, not a value from the settings file, so
// the loader imports it directly instead of through the caller's `importPackage` seam (which exists to keep file data
// from reaching `import` unchecked).
export function isDefaultAgentEntry(entryId: string, packageName: string): boolean {
  return DEFAULT_AGENT_ENTRIES[entryId]?.package === packageName;
}

export interface AgentBundles {
  // Durable extension names, in settings order, for Main's session and for the built-in Executor's conversations.
  readonly main: readonly string[];
  readonly executor: readonly string[];
  // allow-comment: each Executor-bundle entry's assignmentNote, in settings order (BuiltinExecutorOptions.assignmentNotes)
  readonly executorNotes: readonly (() => Promise<AssignmentNote | undefined>)[];
}

// Every name one entry contributes to its bundle: a tool, a task, a prompt section. Two entries contributing one name
// is a settings error naming both, not a silent last-one-wins in the registry.
function contributedNames(agent: AgentAPI): readonly { readonly what: string; readonly name: string }[] {
  const { durable } = agent;
  return [
    ...(durable.tools ?? []).map((tool) => ({ what: "tool", name: tool.name })),
    ...(durable.tasks ?? []).map((task) => ({ what: "task", name: task.definition.name })),
    ...(durable.sections ?? []).map((section) => ({ what: "prompt section", name: section.key })),
    { what: "extension", name: durable.name },
  ];
}

export function agentBundles(agents: ReadonlyMap<string, AgentAPI>): AgentBundles {
  const main: string[] = [];
  const executor: string[] = [];
  const executorNotes: (() => Promise<AssignmentNote | undefined>)[] = [];
  // One owner per name per bundle: Main's `bash` and an Executor's `bash` are different bundles, so they may repeat;
  // two entries in the same bundle may not (the registry would keep the last one silently).
  const owners = new Map<string, string>();
  const claim = (bundle: string, entryId: string, agent: AgentAPI): void => {
    for (const { what, name } of contributedNames(agent)) {
      const key = `${bundle} ${what} ${name}`;
      const owner = owners.get(key);
      if (owner !== undefined) {
        throw new ConfigError("invalid", `extensions.${entryId}: the ${what} "${name}" is already contributed by extensions.${owner} in ${bundle}`);
      }
      owners.set(key, entryId);
    }
  };
  for (const [entryId, agent] of agents) {
    const bundles = agent.scope === "both" ? (["main", "executor"] as const) : ([agent.scope] as const);
    for (const bundle of bundles) claim(bundle, entryId, agent);
    if (agent.scope !== "executor") main.push(agent.durable.name);
    if (agent.scope !== "main") executor.push(agent.durable.name);
    if (agent.scope !== "main" && agent.assignmentNote !== undefined) executorNotes.push(agent.assignmentNote);
  }
  return { main, executor, executorNotes };
}
