// The page's Models view: Main's model and the Executor's, written where a start reads them — the settings file's
// `models` section. Nothing else in the file is the panel's to edit, so a slip on the page can only name another model.
//
// A change is checked by the same check a boot and `check-config` run (the file loads and both roles resolve to a model
// of Pi's registry with a credential), on a copy of the file, before the file itself is touched, and is written through
// the one settings writer the Extensions panel shares (settings-file.ts). The models are one of the settings a
// running Pivot takes without a restart, so the change is applied at once through the caller's `apply` (main.ts wires it
// to the same reconfigure a SIGHUP reload uses) instead of asking for a new process.
//
// There is no second store. The choice a person makes on the page *is* `models.main` / `models.executor`, which is what
// every start applies to the Main Session and to new Tickets: console choice and settings file cannot disagree, so a
// restart keeps the choice instead of reverting to a value the file held before.
import type { LiveSettings } from "@pivot/core";
import { compile } from "@earendil-works/pi-schema";
import { modelChoice, modelsSchema, THINKING_LEVELS, type BuiltinExecutorConfig, type InputConfig, type ModelChoice, type ModelsConfig } from "../config.ts";
import { DEFAULT_THINKING_LEVEL } from "../models.ts";
import { liveOf } from "../reload.ts";
import { SettingsRefused, type SettingsFile } from "../settings-file.ts";

/** The roles whose model the settings file holds: Main and the Executor. */
export const ROLES = ["main", "executor"] as const;
/** One of `ROLES`: the role a model row names. */
export type Role = (typeof ROLES)[number];

/** One of the host's `THINKING_LEVELS`, as the page receives it. */
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

// One row of the view: the model the settings file holds for the role, where it came from, and whether the running
// Pivot resolved it (a saved choice that started nothing yet says so instead).
/** One row of the view: the model the file holds for a role, where it lives, and whether a running Pivot took it. */
export interface RoleRow {
  readonly role: Role;
  readonly model: ModelChoice;
  // Explicit role default. The Executor inherits the shared level when its own key is absent.
  readonly thinkingLevel?: ThinkingLevel;
  readonly inheritedThinkingLevel?: ThinkingLevel;
  readonly builtinModel?: ModelChoice;
  readonly builtinThinkingLevel?: ThinkingLevel;
  // The one place the choice lives. Named so the page can say a restart reads the same value back.
  readonly source: "settings";
  readonly path: string;
  readonly inEffect: boolean;
}

/** What the page may change for one role: the model, its thinking level, or both. */
export interface ModelChange {
  // A model of Pi's registry. The settings file requires one for each role, so it is never cleared here. Left out, either role
  // keeps the model the file holds when the change takes the lock: a level-only change cannot write back a stale one.
  readonly model?: ModelChoice;
  // `null` drops the role's key so its inherited default applies again.
  readonly thinkingLevel?: ThinkingLevel | null;
}

// `live`: the running Pivot took the change now. `restart`: nothing was open to apply it to, so the next start reads it.
// `unchanged`: the file already held it, and nothing was written.
/** What writing a change took: applied at once, read by the next start, or nothing because it was already so. */
export type ModelsApplied = "live" | "restart" | "unchanged";

/** The page's Models view: Main's model and the Executor's, read from and written to the settings file. */
export interface ModelsPanel {
  list(): Promise<readonly RoleRow[]>;
  set(role: Role, change: ModelChange): Promise<{ readonly row: RoleRow; readonly applied: ModelsApplied; readonly warning?: string }>;
}

/** A refused model write, carrying the answer its route gives: `invalid_input` or `unavailable`. */
export class ModelChangeError extends Error {
  readonly code: "invalid_input" | "unavailable";
  constructor(code: "invalid_input" | "unavailable", message: string) {
    super(message);
    this.name = "ModelChangeError";
    this.code = code;
  }
}

interface ModelsPanelDeps {
  // The settings file and its one writer, shared with the Extensions panel so their edits never overwrite each other.
  readonly settings: SettingsFile;
  // The check a boot and `check-config` run of a settings file at `path` (the loader, then the models against Pi's
  // registry). Throws on a file either would refuse.
  readonly validate: (path: string) => Promise<void>;
  // Applies a written choice to the running Pivot, through the same reconfigure a reload of the file uses.
  readonly apply: (live: LiveSettings) => Promise<Exclude<ModelsApplied, "unchanged">>;
  // What the running Pivot resolved from the file; absent before it opens, or when nothing runs.
  readonly effective?: () => LiveSettings | undefined;
}

type RawModels = { main?: ModelChoice; executor?: ModelChoice & { thinkingLevel?: ThinkingLevel }; thinkingLevel?: ThinkingLevel } & Record<string, unknown>;
type RawRoot = { models?: RawModels } & Record<string, unknown>;

const isRole = (value: unknown): value is Role => typeof value === "string" && (ROLES as readonly string[]).includes(value);
const isLevel = (value: unknown): value is ThinkingLevel => typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.length > 0;

// The request parser checks these too; this guards the js caller that is not one.
function validate(role: unknown, change: unknown): void {
  if (!isRole(role)) throw new ModelChangeError("invalid_input", `role must be one of ${ROLES.join(", ")}`);
  const model = (change as { model?: unknown } | null | undefined)?.model;
  const level = (change as { thinkingLevel?: unknown } | null | undefined)?.thinkingLevel;
  const levelOnly = model === undefined && level !== undefined;
  if (!levelOnly && (typeof model !== "object" || model === null || !nonEmpty((model as ModelChoice).provider) || !nonEmpty((model as ModelChoice).model))) {
    throw new ModelChangeError("invalid_input", "model must name {provider, model}");
  }
  if (level !== undefined && level !== null && !isLevel(level)) throw new ModelChangeError("invalid_input", `thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}, or null`);
}

/** Builds the Models view over one settings file, refusing any model a boot of that file would refuse. */
export function createModelsPanel(deps: ModelsPanelDeps): ModelsPanel {
  const file = deps.settings;
  const schema = compile(modelsSchema);
  const modelSchema = compile(modelChoice);

  const readRoot = async (): Promise<RawRoot> => (await file.read()) as RawRoot;

  // A file whose models do not parse is refused here rather than half-shown: nothing on this view could be trusted.
  function modelsOf(root: RawRoot): RawModels {
    const models = root.models;
    if (!schema.check(models)) {
      throw new ModelChangeError("invalid_input", `the settings file's models do not load; fix ${file.path} by hand or run check-config`);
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
    const builtin = (root.executors as { builtin?: BuiltinExecutorConfig } | undefined)?.builtin;
    return ROLES.map((role) => {
      const model = models[role]!;
      const thinkingLevel = role === "main" ? models.thinkingLevel : models.executor?.thinkingLevel;
      return {
        role,
        model: { provider: model.provider, model: model.model },
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        ...(role === "executor" ? {
          inheritedThinkingLevel: models.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
          ...(modelSchema.check(builtin?.model) ? { builtinModel: builtin?.model } : {}),
          ...(builtin?.thinking === undefined ? {} : { builtinThinkingLevel: builtin.thinking }),
        } : {}),
        source: "settings" as const,
        path: file.path,
        inEffect: inEffect(role, model),
      };
    });
  }

  async function change(role: Role, request: ModelChange): Promise<{ row: RoleRow; applied: ModelsApplied; warning?: string }> {
    validate(role, request);
    // Read with the text and target this write expects to find again when it publishes: an editor saving the file while
    // the candidate is checked must cost the request, not its setting.
    const { root, snapshot } = await file.readSnapshot();
    const models = modelsOf(root as RawRoot);
    const current = models[role]!;
    // A level-only request must use the model read under the lock, not one from a stale panel.
    const nextModel: ModelChoice = request.model === undefined ? { ...current } : { ...current, provider: request.model.provider, model: request.model.model };
    const currentLevel = role === "main" ? models.thinkingLevel : models.executor?.thinkingLevel;
    const levelChanged = request.thinkingLevel !== null && request.thinkingLevel !== undefined && request.thinkingLevel !== currentLevel;
    const levelCleared = request.thinkingLevel === null && currentLevel !== undefined;
    if (current.provider === nextModel.provider && current.model === nextModel.model && !levelChanged && !levelCleared) {
      const row = rowsOf(root).find((candidate) => candidate.role === role)!;
      return { row, applied: "unchanged" };
    }

    const nextModels: RawModels = { ...models, [role]: nextModel };
    if (request.thinkingLevel !== undefined) {
      const target = role === "main" ? nextModels : nextModels.executor!;
      if (request.thinkingLevel === null) delete target.thinkingLevel;
      else target.thinkingLevel = request.thinkingLevel;
    }
    const nextRoot: RawRoot = { ...root, models: nextModels };
    await file.replace(nextRoot, deps.validate, { expected: snapshot });
    // Read after the apply below, so a row never says a choice is out of effect because the page answered first.
    const row = (): RoleRow => rowsOf(nextRoot).find((candidateRow) => candidateRow.role === role)!;
    // The live settings a reload of the written file would apply, so a reload and this click can never disagree. A
    // models write carries the file's own `input.mode`, so it reports the file as it is instead of an absent change.
    const maxTurns = (nextRoot.executors as { builtin?: { maxTurns?: number } } | undefined)?.builtin?.maxTurns;
    const live = liveOf(nextModels as ModelsConfig, maxTurns, (nextRoot as { input?: InputConfig }).input?.mode ?? "queue");
    try {
      const applied = await deps.apply(live);
      return { row: row(), applied };
    } catch (error) {
      // The file is written and the next start will read it; saying "not applied" would be the lie, so it is named.
      const detail = error instanceof Error ? error.message : "unknown error";
      return { row: row(), applied: "restart", warning: `saved to ${file.path}, but the running Pivot did not take it: ${detail}` };
    }
  }

  return {
    list: async () => rowsOf(await readRoot()),
    set: (role, request) => file.exclusive(() => change(role, request)).catch((error: unknown) => {
      if (error instanceof SettingsRefused) throw new ModelChangeError("invalid_input", `the change was not written: ${error.message}`);
      throw error;
    }),
  };
}
