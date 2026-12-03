// Run an extension's setup and persist the resulting settings entry.
import { compile } from "@earendil-works/pi-schema";
import type { PivotExtensionDefinition, ExtensionSetup, SetupChoice } from "@pivot/extension-api";
import { CONFIG_SCHEMA_FILE, writeConfigSchema } from "./config-schema.ts";
import { withDefaultAgentEntries } from "./agent-entries.ts";
import { CONFIG_VERSION, loadExtensionEntries } from "./config.ts";
import { readSettingsSnapshot, SettingsRefused, writeCliSettings, type SettingsSnapshot } from "./settings-file.ts";

// Messages name files, flags and entries, never a value from them.
export class HostSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostSetupError";
  }
}

export interface SetupDeps {
  readonly argv: readonly string[];
  readonly homeDir: string;
  readonly configPath: string;
  readonly choose: (question: string, choices: readonly SetupChoice[]) => Promise<string>;
  readonly log: (line: string) => void;
  readonly importPackage?: (specifier: string) => Promise<unknown>;
}

interface ParsedArgs {
  readonly entryId: string;
  readonly flags: Readonly<Record<string, string>>;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) throw new HostSetupError(`flag ${arg} needs a value`);
    flags[arg.slice(2)] = value;
  }
  const [entryId, ...extra] = positional;
  if (entryId === undefined || extra.length > 0) {
    throw new HostSetupError("usage: npm run setup -w @pivot/host -- <entryId> [--package <name>] [--instance <name>] [--<option> <value>...]");
  }
  return { entryId, flags };
}

async function readConfigSnapshot(path: string): Promise<SettingsSnapshot | undefined> {
  try {
    return await readSettingsSnapshot(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new HostSetupError(`Settings file ${path} cannot be read`);
  }
}

function parseConfig(text: string, path: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Falls through: the parser's message can quote the file.
  }
  throw new HostSetupError(`Settings file ${path} is not a JSON object; fix or remove it first`);
}

function configuredEntry(current: Record<string, unknown> | undefined, packageName: string, settings: unknown) {
  const entry: Record<string, unknown> = { ...current, package: packageName, settings };
  const reset: string[] = [];
  if (typeof current?.package === "string" && current.package !== packageName) {
    // These options describe the old package's attach points; the replacement starts with its own defaults.
    for (const key of ["provides", "description", "model"]) {
      if (!(key in entry)) continue;
      delete entry[key];
      reset.push(key);
    }
  }
  return { entry, reset };
}

async function configurePackage(
  packageName: string,
  importPackage: NonNullable<SetupDeps["importPackage"]>,
  context: Parameters<ExtensionSetup>[0],
  log: SetupDeps["log"],
): Promise<unknown> {
  let loaded: { pivotExtension?: PivotExtensionDefinition; setup?: ExtensionSetup };
  try {
    loaded = (await importPackage(packageName)) as typeof loaded;
  } catch {
    throw new HostSetupError(`cannot import package "${packageName}"`);
  }
  if (typeof loaded.setup !== "function") throw new HostSetupError(`package "${packageName}" exports no setup`);
  if (loaded.pivotExtension === undefined) throw new HostSetupError(`package "${packageName}" exports no pivotExtension`);

  const result = await loaded.setup(context);
  const validate = compile(loaded.pivotExtension.settingsSchema);
  if (!validate.check(result.settings)) {
    throw new HostSetupError(`setup of "${packageName}" produced settings that fail the extension's own schema`);
  }
  // The entry is still written: a deprecated package keeps working; the person is told what to move to.
  if (loaded.pivotExtension.deprecated !== undefined) log(`setup: ${packageName} is deprecated: ${loaded.pivotExtension.deprecated}`);
  return result.settings;
}

export async function runSetup(deps: SetupDeps): Promise<void> {
  const { entryId, flags } = parseArgs(deps.argv);
  const { package: packageFlag, instance: instanceFlag, ...options } = flags;
  const importPackage = deps.importPackage ?? ((specifier: string) => import(specifier));

  const snapshot = await readConfigSnapshot(deps.configPath);
  const config = snapshot === undefined ? undefined : parseConfig(snapshot.text, deps.configPath);
  const entries = (config?.extensions ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const current = entries[entryId];
  const currentPackage = typeof current?.package === "string" ? current.package : undefined;
  const packageName = packageFlag ?? currentPackage;
  if (packageName === undefined) throw new HostSetupError(`entry "${entryId}" is not in the settings file; pass --package <name>`);
  const instance = typeof config?.instance === "string" ? config.instance : instanceFlag;
  if (instance === undefined || instance === "") {
    throw new HostSetupError("the settings file has no instance yet; pass --instance <name>");
  }

  const settings = await configurePackage(packageName, importPackage, { entryId, homeDir: deps.homeDir, options, choose: deps.choose }, deps.log);
  const { entry, reset } = configuredEntry(current, packageName, settings);
  const next = {
    ...config,
    $schema: typeof config?.$schema === "string" ? config.$schema : `./${CONFIG_SCHEMA_FILE}`,
    version: CONFIG_VERSION,
    instance,
    extensions: { ...entries, [entryId]: entry },
  };
  try {
    await writeCliSettings(deps.configPath, next, snapshot);
  } catch (error) {
    if (error instanceof SettingsRefused) throw new HostSetupError(`${error.message}; run setup again`);
    throw error;
  }
  if (reset.length > 0) deps.log(`setup: reset ${reset.join(", ")} for extensions.${entryId} after changing its package`);
  try {
    await writeConfigSchema(deps.configPath, await loadExtensionEntries(withDefaultAgentEntries(next.extensions as never), deps.configPath, importPackage));
  } catch (error) {
    deps.log(`setup: the editor schema ${CONFIG_SCHEMA_FILE} was not refreshed (${error instanceof Error ? error.name : "error"})`);
  }
  deps.log(`setup: wrote extensions.${entryId} to ${deps.configPath}`);
}
