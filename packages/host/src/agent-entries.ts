// What the host does with the `agent` attach point: it reads the composed entries, refuses a name two entries both
// contribute, and hands the core the Durable extension names of each bundle (issue 08).
//
// Today's tools stay on with no line in the settings file because the host supplies these entries itself when the file
// names no entry with that id. The file wins whenever it does: `"tool-bash": {"package": "@pivot/coding-tools", "enabled":
// false}` is how one tool is switched off, and nothing else in the deployment changes.
import type { AgentAPI } from "@pivot/extension-api";
import { ConfigError } from "./config-error.ts";

interface DefaultAgentEntry {
  readonly package: string;
  readonly settings: unknown;
}

/** The host's allowlist. Entries with settings run by default, those with setup require explicit activation. */
export const BUNDLED_ENTRIES = {
  "tool-bash": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  "tool-read": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  "tool-write": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  "tool-edit": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  "tool-codemode": { package: "@pivot/coding-tools", settings: { scope: "both" } },
  skills: { package: "@pivot/agent-skills", settings: {} },
  "reply-policy": { package: "@pivot/reply-policy", settings: {} },
  messenger: { package: "@pivot/extension-messenger", setup: "messenger" },
  schedule: { package: "@pivot/extension-schedule", setup: "notify" },
  watchdog: { package: "@pivot/extension-watchdog", setup: "notify" },
  emphasis: { package: "@pivot/extension-emphasis", setup: "empty" },
  notifications: { package: "@pivot/extension-notify", setup: "notifications" },
} as const;

/** Grant bundled catalogs no panel inputs. Only the named status panels may read their public facts. */
export function bundledViewGrants(entries: readonly { entryId: string; packageName: string }[]) {
  const grants = new Map([
    ["notifications", { packageName: BUNDLED_ENTRIES.notifications.package, inputKinds: ["notifications"] }],
    ["update", { packageName: "@pivot/extension-update", inputKinds: ["update"] }],
  ]);
  for (const { entryId, packageName } of entries) {
    if (packageIdentity(packageName) === packageIdentity(BUNDLED_ENTRIES.emphasis.package)) {
      grants.set(entryId, { packageName, inputKinds: [] });
    }
  }
  return grants;
}

/** Explicit public keys for bundled schemas that predate settings/1. New properties stay private. */
export function publicSettings(packageName: string): readonly string[] {
  const identity = packageIdentity(packageName);
  if (identity === packageIdentity(BUNDLED_ENTRIES.notifications.package)) {
    return ["browser", "mac", "question", "blocked", "ready", "failed", "scheduled", "update", "resources", "memoryPercent", "quiet"];
  }
  return [BUNDLED_ENTRIES.schedule, BUNDLED_ENTRIES.watchdog].some(item => packageIdentity(item.package) === identity) ? ["notify"] : [];
}

// Each coding tool has its own entry so disabling one leaves the others untouched.
export const DEFAULT_AGENT_ENTRIES: Readonly<Record<string, DefaultAgentEntry>> = Object.fromEntries(
  Object.entries(BUNDLED_ENTRIES).flatMap(([id, entry]) => "settings" in entry ? [[id, entry]] : []),
);

/** Resolve aliases from the loader's directory without executing package code. */
export function packageIdentity(specifier: string): string {
  try {
    return import.meta.resolve(specifier);
  } catch {
    return specifier;
  }
}

type ConfiguredEntries = Readonly<Record<string, { readonly package: string; readonly settings: unknown }>>;

// Settings entries as the loader will read them: the file's own, then every default entry the file did not name.
export function withDefaultAgentEntries<T extends ConfiguredEntries>(extensions: T): T {
  const merged: Record<string, { readonly package: string; readonly settings: unknown }> = { ...extensions };
  for (const [entryId, entry] of Object.entries(DEFAULT_AGENT_ENTRIES)) {
    if (Object.hasOwn(merged, entryId)) continue;
    // A named skill bundle or a tool selected explicitly already owns that default, even when switched off.
    const alias = Object.values(extensions).some((configured) => {
      if (packageIdentity(configured.package) !== packageIdentity(entry.package)) return false;
      return !entryId.startsWith("tool-") || (configured.settings as { tool?: unknown } | null)?.tool === entryId.slice("tool-".length);
    });
    if (!alias) merged[entryId] = entry;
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
  }
  return { main, executor };
}
