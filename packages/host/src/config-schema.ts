import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ATTACH_POINTS } from "@pivot/extension-api";
import { modelChoice, rootSchema, type LoadedEntry } from "./config.ts";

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

// The editor schema of the settings file: the loader's root shape, with each installed extension's own settings schema
// under its entry. The root keys come from rootSchema, so the editor never flags a key the loader accepts.
export function configJsonSchema(entries: readonly LoadedEntry[]): object {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...rootSchema,
    properties: {
      ...(rootSchema.properties as Record<string, unknown>),
      extensions: {
        type: "object",
        properties: Object.fromEntries(
          entries.map((entry) => [entry.entryId, entryShape({ const: entry.packageName }, entry.definition.settingsSchema)]),
        ),
        additionalProperties: entryShape({ type: "string", minLength: 1 }, { type: "object" }),
      },
    },
  };
}

export async function writeConfigSchema(configPath: string, entries: readonly LoadedEntry[]): Promise<string> {
  const path = join(dirname(configPath), CONFIG_SCHEMA_FILE);
  await writeFile(path, `${JSON.stringify(configJsonSchema(entries), null, 2)}\n`);
  return path;
}
