import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ATTACH_POINTS } from "@pivot/extension-api";
import {
  CONFIG_VERSION,
  consoleSchema,
  executorsSchema,
  promptsSchema,
  modelChoice,
  modelsSchema,
  operatorSchema,
  serverSchema,
  runtimeSchema,
  timeZoneSchema,
  type LoadedEntry,
} from "./config.ts";

export const CONFIG_SCHEMA_FILE = "config.schema.json";

const entryShape = (packageSchema: object, settingsSchema: object): object => ({
  type: "object",
  properties: {
    package: packageSchema,
    settings: settingsSchema,
    description: { type: "string", minLength: 1 },
    model: modelChoice,
    enabled: { type: "boolean" },
    provides: { type: "array", items: { enum: [...ATTACH_POINTS] }, minItems: 1 },
  },
  required: ["package", "settings"],
  additionalProperties: false,
});

// The editor schema of the settings file: the root shape, plus each installed extension's own settings schema under its entry.
export function configJsonSchema(entries: readonly LoadedEntry[]): object {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      $schema: { type: "string" },
      version: { const: CONFIG_VERSION },
      instance: { type: "string", minLength: 1 },
      models: modelsSchema,
      executors: executorsSchema,
      operator: operatorSchema,
      server: serverSchema,
      console: consoleSchema,
      runtime: runtimeSchema,
      prompts: promptsSchema,
      // The deprecated name: still in the editor schema so an older settings file validates, gone in the next release.
      instructions: promptsSchema,
      timeZone: timeZoneSchema,
      extensions: {
        type: "object",
        properties: Object.fromEntries(
          entries.map((entry) => [entry.entryId, entryShape({ const: entry.packageName }, entry.definition.settingsSchema)]),
        ),
        additionalProperties: entryShape({ type: "string", minLength: 1 }, { type: "object" }),
      },
    },
    required: ["version", "instance", "models", "extensions"],
    additionalProperties: false,
  };
}

export async function writeConfigSchema(configPath: string, entries: readonly LoadedEntry[]): Promise<string> {
  const path = join(dirname(configPath), CONFIG_SCHEMA_FILE);
  await writeFile(path, `${JSON.stringify(configJsonSchema(entries), null, 2)}\n`);
  return path;
}
