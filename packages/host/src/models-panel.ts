// The page's Models view: Main's model and the Executor's, written where a start reads them — the settings file's
// `models` section. Nothing else in the file is the panel's to edit, so a slip on the page can only name another model.
//
// A change is checked by the same check a boot and `check-config` run (the file loads and both roles resolve to a model
// of Pi's registry with a credential), on a copy of the file, before the file itself is touched; the previous file is
// copied to the backups directory first and the new one replaces it in one rename. The models are one of the settings a
// running Pivot takes without a restart, so the change is applied at once through the caller's `apply` (main.ts wires it
// to the same reconfigure a SIGHUP reload uses) instead of asking for a new process.
//
// There is no second store. The choice a person makes on the page *is* `models.main` / `models.executor`, which is what
// every start applies to the Main Session and to new Tickets: console choice and settings file cannot disagree, so a
// restart keeps the choice instead of reverting to a value the file held before.
import { chmod, copyFile, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { LiveSettings } from "@pivot/core";
import { compile } from "@earendil-works/pi-schema";
import { ConfigError, modelsSchema, THINKING_LEVELS, type ModelChoice, type ModelsConfig } from "./config.ts";
import { liveOf } from "./reload.ts";

export const ROLES = ["main", "executor"] as const;
export type Role = (typeof ROLES)[number];

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

// One row of the view: the model the settings file holds for the role, where it came from, and whether the running
// Pivot resolved it (a saved choice that started nothing yet says so instead).
export interface RoleRow {
  readonly role: Role;
  readonly model: ModelChoice;
  // Main's thinking level (`models.thinkingLevel`); absent for the Executor, whose level is its own entry's setting.
  readonly thinkingLevel?: ThinkingLevel;
  // The one place the choice lives. Named so the page can say a restart reads the same value back.
  readonly source: "settings";
  readonly path: string;
  readonly inEffect: boolean;
}

export interface ModelChange {
  // A model of Pi's registry. The settings file requires one for each role, so it is never cleared here.
  readonly model: ModelChoice;
  // Main only. `null` drops the key, and the host's own default level applies again.
  readonly thinkingLevel?: ThinkingLevel | null;
}

// `live`: the running Pivot took the change now. `restart`: nothing was open to apply it to, so the next start reads it.
// `unchanged`: the file already held it, and nothing was written.
export type ModelsApplied = "live" | "restart" | "unchanged";

export interface ModelsPanel {
  list(): Promise<readonly RoleRow[]>;
  set(role: Role, change: ModelChange): Promise<{ readonly row: RoleRow; readonly applied: ModelsApplied; readonly warning?: string }>;
}

export class ModelChangeError extends Error {
  readonly code: "invalid_input" | "unavailable";
  constructor(code: "invalid_input" | "unavailable", message: string) {
    super(message);
    this.name = "ModelChangeError";
    this.code = code;
  }
}

export interface ModelsPanelDeps {
  readonly path: string;
  readonly backupDir: string;
  // The check a boot and `check-config` run of a settings file at `path` (the loader, then the models against Pi's
  // registry). Throws on a file either would refuse.
  readonly validate: (path: string) => Promise<void>;
  // Applies a written choice to the running Pivot, through the same reconfigure a reload of the file uses.
  readonly apply: (live: LiveSettings) => Promise<Exclude<ModelsApplied, "unchanged">>;
  // What the running Pivot resolved from the file; absent before it opens, or when nothing runs.
  readonly effective?: () => LiveSettings | undefined;
  readonly now?: () => Date;
}

type RawModels = { main?: ModelChoice; executor?: ModelChoice; thinkingLevel?: ThinkingLevel } & Record<string, unknown>;
type RawRoot = { models?: RawModels } & Record<string, unknown>;

const isRole = (value: unknown): value is Role => typeof value === "string" && (ROLES as readonly string[]).includes(value);
const isLevel = (value: unknown): value is ThinkingLevel => typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.length > 0;

// The request parser checks these too; this guards the js caller that is not one.
function validate(role: unknown, change: unknown): void {
  if (!isRole(role)) throw new ModelChangeError("invalid_input", `role must be one of ${ROLES.join(", ")}`);
  const model = (change as { model?: unknown } | null | undefined)?.model;
  if (typeof model !== "object" || model === null || !nonEmpty((model as ModelChoice).provider) || !nonEmpty((model as ModelChoice).model)) {
    throw new ModelChangeError("invalid_input", "model must name {provider, model}");
  }
  const level = (change as { thinkingLevel?: unknown }).thinkingLevel;
  if (level !== undefined && level !== null && !isLevel(level)) throw new ModelChangeError("invalid_input", `thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}, or null`);
  if (role !== "main" && level !== undefined) {
    throw new ModelChangeError("invalid_input", "the Executor's thinking level is its own entry's setting (executors.builtin.thinking); name none here");
  }
}

export function createModelsPanel(deps: ModelsPanelDeps): ModelsPanel {
  const now = deps.now ?? (() => new Date());
  // One change at a time: two clicks never read the same file and both write it.
  let queue: Promise<unknown> = Promise.resolve();
  const schema = compile(modelsSchema);

  const readRoot = async (): Promise<RawRoot> => JSON.parse(await readFile(deps.path, "utf8")) as RawRoot;

  // A file whose models do not parse is refused here rather than half-shown: nothing on this view could be trusted.
  function modelsOf(root: RawRoot): RawModels {
    const models = root.models;
    if (!schema.check(models)) {
      throw new ModelChangeError("invalid_input", `the settings file's models do not load; fix ${deps.path} by hand or run check-config`);
    }
    return models as RawModels;
  }

  function rowsOf(root: RawRoot): RoleRow[] {
    const models = modelsOf(root);
    const live = deps.effective?.();
    const inEffect = (role: Role, model: ModelChoice): boolean => {
      const running = role === "main" ? live?.mainModel : live?.executorModel;
      return running !== undefined && running.provider === model.provider && running.modelId === model.model;
    };
    return ROLES.map((role) => {
      const model = models[role]!;
      return {
        role,
        model: { provider: model.provider, model: model.model },
        ...(role === "main" && models.thinkingLevel !== undefined ? { thinkingLevel: models.thinkingLevel } : {}),
        source: "settings" as const,
        path: deps.path,
        inEffect: inEffect(role, model),
      };
    });
  }

  async function change(role: Role, request: ModelChange): Promise<{ row: RoleRow; applied: ModelsApplied; warning?: string }> {
    validate(role, request);
    const root = await readRoot();
    const models = modelsOf(root);
    const current = models[role]!;
    const nextModel: ModelChoice = { provider: request.model.provider, model: request.model.model };
    const levelChanged = role === "main" && request.thinkingLevel !== null && request.thinkingLevel !== undefined && request.thinkingLevel !== models.thinkingLevel;
    const levelCleared = role === "main" && request.thinkingLevel === null && models.thinkingLevel !== undefined;
    if (current.provider === nextModel.provider && current.model === nextModel.model && !levelChanged && !levelCleared) {
      const row = rowsOf(root).find((candidate) => candidate.role === role)!;
      return { row, applied: "unchanged" };
    }

    const nextModels: RawModels = { ...models, [role]: nextModel };
    if (role === "main" && request.thinkingLevel !== undefined) {
      if (request.thinkingLevel === null) delete nextModels.thinkingLevel;
      else nextModels.thinkingLevel = request.thinkingLevel;
    }
    const nextRoot: RawRoot = { ...root, models: nextModels };
    const text = `${JSON.stringify(nextRoot, null, 2)}\n`;
    // The file itself, not a link to it: the rename below replaces what it names.
    const target = await realpath(deps.path);
    const mode = (await stat(target)).mode & 0o777;
    const candidate = join(dirname(target), `.${basename(target)}.models-${process.pid}.tmp`);
    let written: RawRoot;
    try {
      await rm(candidate, { force: true });
      const handle = await open(candidate, "wx", mode);
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(candidate, mode);
      try {
        await deps.validate(candidate);
      } catch (error) {
        const detail = error instanceof ConfigError || error instanceof Error ? error.message.replaceAll(candidate, deps.path) : "the settings would not load";
        throw new ModelChangeError("invalid_input", `the change was not written: ${detail}`);
      }
      await mkdir(deps.backupDir, { recursive: true, mode: 0o700 });
      const stamp = now().toISOString().replaceAll(":", "-");
      await copyFile(target, join(deps.backupDir, `config-${stamp}.json`));
      await rename(candidate, target);
      written = nextRoot;
    } finally {
      await rm(candidate, { force: true });
    }
    // Read after the apply below, so a row never says a choice is out of effect because the page answered first.
    const row = (): RoleRow => rowsOf(written).find((candidateRow) => candidateRow.role === role)!;
    // The live settings a reload of the written file would apply, so a reload and this click can never disagree.
    const maxTurns = (written.executors as { builtin?: { maxTurns?: number } } | undefined)?.builtin?.maxTurns;
    const live = liveOf(nextModels as ModelsConfig, maxTurns);
    try {
      const applied = await deps.apply(live);
      return { row: row(), applied };
    } catch (error) {
      // The file is written and the next start will read it; saying "not applied" would be the lie, so it is named.
      const detail = error instanceof Error ? error.message : "unknown error";
      return { row: row(), applied: "restart", warning: `saved to ${deps.path}, but the running Pivot did not take it: ${detail}` };
    }
  }

  return {
    list: async () => rowsOf(await readRoot()),
    set(role, request) {
      const run = queue.then(() => change(role, request));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
