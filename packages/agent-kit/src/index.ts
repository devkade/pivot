// What a tool package is: its constructor and its test. `defineTool` writes the rest, so a package built with it holds
// one tool whose name is its own: `@pivot/tool-<name>` provides the tool `<name>` (issue 13's answer; `check:deps` rule
// B15 checks the package name against it). A package that serves several tools, one entry each (`@pivot/coding-tools`),
// builds each entry with `definePivotExtensionDefinition` instead; there an entry id names its tool, and a host test
// (`agent-entries.test.ts`, "a coding tool's entry id names its tool") checks it.
import { defineExtension } from "@earendil-works/pi-durable";
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { obj, type Schema } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import type { AgentAPI, CheckResult, HostServices, PivotExtensionDefinition } from "@pivot/extension-api";

// The Durable extension name a tool package installs under. One tool, one extension, one name: a second entry of the
// same package would install under the same name, which the host refuses before the registry ever sees it.
export function toolExtensionName(tool: string): string {
  return `pivot.tool.${tool}`;
}

export interface ToolPackage<S> {
  // The tool's name, which the package name promises: `@pivot/tool-<name>`.
  readonly name: string;
  // Which bundle the tool joins. `main` is the Main Session, `executor` a Ticket's conversation.
  readonly scope: AgentAPI["scope"];
  // The entry's settings slice. Omitted: the entry takes no settings.
  readonly settingsSchema?: Schema<S>;
  // Builds the one tool this package is. Called once per entry, synchronously; anything expensive initialises lazily
  // inside the tool itself.
  create(settings: S, services: HostServices): ToolRegistration;
  check?(settings: S, services: HostServices): Promise<readonly CheckResult[]>;
}

const NO_SETTINGS = obj({});

export function defineTool<S>(tool: ToolPackage<S>): PivotExtensionDefinition<S> {
  return definePivotExtensionDefinition<S>({
    settingsSchema: tool.settingsSchema ?? (NO_SETTINGS as unknown as Schema<S>),
    create(settings, services) {
      const registration = tool.create(settings, services);
      // The package name promises the tool name; a constructor that renames its tool would break that promise at
      // runtime, where only a model would notice.
      if (registration.name !== tool.name) {
        throw new TypeError(`@pivot/tool-${tool.name} must build the tool "${tool.name}", not "${registration.name}"`);
      }
      const durable: Extension = defineExtension({ name: toolExtensionName(tool.name), tools: [registration] }) as Extension;
      return { agent: { kind: "agent", scope: tool.scope, durable } };
    },
    ...(tool.check === undefined ? {} : { check: tool.check.bind(tool) }),
  });
}
