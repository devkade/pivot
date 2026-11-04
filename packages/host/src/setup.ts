import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import type { PivotPluginDefinition, PluginSetup, SetupChoice } from "@pivot/plugin-sdk";
import { CONFIG_SCHEMA_FILE, writeConfigSchema } from "./config-schema.ts";
import { CONFIG_VERSION, loadPivotConfig } from "./config.ts";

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
  readonly authPath: string;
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

async function readJsonObject(path: string, what: string): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new HostSetupError(`${what} ${path} cannot be read`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Falls through: the parser's message can quote the file.
  }
  throw new HostSetupError(`${what} ${path} is not a JSON object; fix or remove it first`);
}

export async function runSetup(deps: SetupDeps): Promise<void> {
  const { entryId, flags } = parseArgs(deps.argv);
  const { package: packageFlag, instance: instanceFlag, ...options } = flags;
  const importPackage = deps.importPackage ?? ((specifier: string) => import(specifier));

  const config = await readJsonObject(deps.configPath, "Settings file");
  const entries = (config?.plugins ?? {}) as Record<string, { package?: unknown } | undefined>;
  const packageName = packageFlag ?? (typeof entries[entryId]?.package === "string" ? (entries[entryId]!.package as string) : undefined);
  if (packageName === undefined) throw new HostSetupError(`entry "${entryId}" is not in the settings file; pass --package <name>`);
  const instance = typeof config?.instance === "string" ? config.instance : instanceFlag;
  if (instance === undefined || instance === "") {
    throw new HostSetupError("the settings file has no instance yet; pass --instance <name>");
  }

  let loaded: { pivotPlugin?: PivotPluginDefinition; setup?: PluginSetup };
  try {
    loaded = (await importPackage(packageName)) as typeof loaded;
  } catch {
    throw new HostSetupError(`cannot import package "${packageName}"`);
  }
  if (typeof loaded.setup !== "function") throw new HostSetupError(`package "${packageName}" exports no setup`);
  if (loaded.pivotPlugin === undefined) throw new HostSetupError(`package "${packageName}" exports no pivotPlugin`);

  const result = await loaded.setup({ entryId, homeDir: deps.homeDir, options, choose: deps.choose });
  const validate = compile(loaded.pivotPlugin.settingsSchema);
  if (!validate.check(result.settings)) {
    throw new HostSetupError(`setup of "${packageName}" produced settings that fail the plugin's own schema`);
  }

  const auth = (await readJsonObject(deps.authPath, "Credential file")) ?? {};
  await mkdir(dirname(deps.authPath), { recursive: true, mode: 0o700 });
  await writeFile(deps.authPath, `${JSON.stringify({ ...auth, [result.credential.name]: { type: "api_key", key: result.credential.value } }, null, 2)}\n`, {
    mode: 0o600,
  });
  await chmod(deps.authPath, 0o600);

  const next = {
    $schema: typeof config?.$schema === "string" ? config.$schema : `./${CONFIG_SCHEMA_FILE}`,
    version: CONFIG_VERSION,
    instance,
    plugins: { ...entries, [entryId]: { package: packageName, settings: result.settings } },
  };
  await mkdir(dirname(deps.configPath), { recursive: true });
  await writeFile(deps.configPath, `${JSON.stringify(next, null, 2)}\n`);
  try {
    const loadedConfig = await loadPivotConfig({ path: deps.configPath, ...(deps.importPackage ? { importPackage: deps.importPackage } : {}) });
    await writeConfigSchema(deps.configPath, loadedConfig.entries);
  } catch (error) {
    deps.log(`setup: the editor schema ${CONFIG_SCHEMA_FILE} was not refreshed (${error instanceof Error ? error.name : "error"})`);
  }
  deps.log(`setup: wrote credential "${result.credential.name}" to ${deps.authPath} (mode 0600) and plugins.${entryId} to ${deps.configPath}`);
}
