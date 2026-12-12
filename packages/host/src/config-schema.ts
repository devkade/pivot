import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ATTACH_POINTS } from "@pivot/extension-api";
import { modelChoice, rootSchema, type LoadedEntry } from "./config.ts";

export const CONFIG_SCHEMA_FILE = "config.schema.json";

const entryShape = (packageSchema: object, settingsSchema: object): object => ({
  type: "object",
  properties: {
    package: { description: "Extension package to load; applies by automatic swap. Required for each entry.", ...packageSchema },
    settings: { description: "Settings validated by the extension's own settings schema; applies by automatic swap. Default: none (required).", ...settingsSchema },
    description: { type: "string", minLength: 1, description: "Description of an Executor entry shown to Main; applies by automatic swap. Default: none." },
    model: modelChoice,
    enabled: { type: "boolean", description: "Load this extension entry; applies by automatic swap. Default: true." },
    provides: { type: "array", items: { enum: [...ATTACH_POINTS], description: "An attachment point exposed by this entry." }, minItems: 1, description: "Attachment points this entry exposes; applies by automatic swap. Default: all attachment points the extension provides." },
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
