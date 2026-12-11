import type { ModelRef } from "@earendil-works/pi-durable";
import type { ExecutorAPI } from "@pivot/extension-api";
import type { PivotExtensionTable } from "@pivot/extension-api/chord";
import { BUILTIN_EXECUTOR_ID } from "./builtin-executor.ts";
import { CoreError } from "./errors.ts";
import type { PivotCoreOptions } from "./options.ts";

// An Executor the core can start work on now.
interface ResolvedExecutor {
  readonly id: string;
  readonly extension: ExecutorAPI;
  readonly description: string;
  readonly model: ModelRef;
  // P7's count limit, taken from the settings entry when it names one, else from the extension itself.
  readonly maxSessions: number;
}

// What a Ticket stores is an id; this set turns it into an Executor, or into nothing when that Executor is not available
// in this process. Nothing here names an extension: ids and the extension table come from the options.
export interface ExecutorSet {
  readonly defaultId: string;
  // The Executor of a Ticket's input (the stored id, else the default), or undefined when it is not available now.
  of(input: { readonly executor?: string; readonly model?: ModelRef }): ResolvedExecutor | undefined;
  // The id of a Ticket's input, available or not.
  idOf(input: { readonly executor?: string }): string;
  // Every available Executor, the built-in first.
  available(): readonly ResolvedExecutor[];
  // Validates an id a caller asked for; no id means the default. Throws invalid_input for an id that is not available.
  choose(requested: unknown, where: string): string;
  // A model override is actionable only for an Executor with a Pivot-managed conversation.
  checkModel(id: string, where: string): void;
  // The same, for a thinking level: an Executor that manages its own session never applies Pivot's choice.
  checkThinking(id: string, where: string): void;
}

// Called once at creation: a wrong combination of options is a programming error of the host, not a state to survive.
export function checkExecutorOptions(options: PivotCoreOptions): void {
  const entries = options.executors ?? {};
  const hasBuiltin = options.builtinExecutor !== undefined;
  if (Object.hasOwn(entries, BUILTIN_EXECUTOR_ID)) {
    throw new Error(`The executor id "${BUILTIN_EXECUTOR_ID}" is reserved for the built-in Executor`);
  }
  const fallback = options.defaultExecutor ?? BUILTIN_EXECUTOR_ID;
  if (fallback === BUILTIN_EXECUTOR_ID ? !hasBuiltin : !Object.hasOwn(entries, fallback)) {
    throw new Error(
      options.defaultExecutor === undefined
        ? "No Executor: pass builtinExecutor, or defaultExecutor naming a configured entry"
        : `The default executor "${options.defaultExecutor}" is not configured`,
    );
  }
}

export function createExecutorSet(options: PivotCoreOptions, builtin: ExecutorAPI | undefined, table: () => PivotExtensionTable): ExecutorSet {
  const entries = options.executors ?? {};
  const defaultId = options.defaultExecutor ?? BUILTIN_EXECUTOR_ID;
  // A plain ExecutorExtension may predate the contract field; the core reads it as "no limit" rather than refuse to boot.
  const limitOf = (extension: ExecutorAPI | undefined): number => extension?.maxSessions ?? Number.POSITIVE_INFINITY;

  function resolve(id: string): ResolvedExecutor | undefined {
    if (id === BUILTIN_EXECUTOR_ID) {
      return builtin === undefined
        ? undefined
        : { id, extension: builtin, description: builtin.description, model: options.builtinExecutor?.model ?? options.executorModel, maxSessions: limitOf(builtin) };
    }
    if (!Object.hasOwn(entries, id)) return undefined;
    const entry = entries[id]!;
    const extension = table().get(entry.extension)?.value as ExecutorAPI | undefined;
    if (extension?.kind !== "executor") return undefined;
    return {
      id,
      extension,
      description: entry.description ?? extension.description,
      model: entry.model ?? options.executorModel,
      maxSessions: entry.maxSessions ?? limitOf(extension),
    };
  }

  const available = (): readonly ResolvedExecutor[] =>
    [BUILTIN_EXECUTOR_ID, ...Object.keys(entries)].flatMap((id) => {
      const found = resolve(id);
      return found === undefined ? [] : [found];
    });

  return {
    defaultId,
    of: (input) => {
      const executor = resolve(input.executor ?? defaultId);
      return executor === undefined || input.model === undefined ? executor : { ...executor, model: input.model };
    },
    idOf: (input) => input.executor ?? defaultId,
    available,
    checkModel(id, where) {
      if (resolve(id)?.extension.agentProfile === undefined) {
        throw new CoreError("invalid_input", `${where}: executor "${id}" manages its own model; a Ticket model requires a Pivot-managed Executor conversation`);
      }
    },
    checkThinking(id, where) {
      if (resolve(id)?.extension.agentProfile === undefined) {
        throw new CoreError("invalid_input", `${where}: executor "${id}" manages its own session; a Ticket thinking level requires a Pivot-managed Executor conversation`);
      }
    },
    choose(requested, where) {
      if (requested === undefined) return defaultId;
      if (typeof requested !== "string" || requested === "") {
        throw new CoreError("invalid_input", `${where}: executor must be the id of an available Executor`);
      }
      if (resolve(requested) === undefined) {
        throw new CoreError("invalid_input", `${where}: unknown executor "${requested}"; available: ${available().map((item) => item.id).join(", ")}`);
      }
      return requested;
    },
  };
}
