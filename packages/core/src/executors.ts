import type { ModelRef } from "@earendil-works/pi-durable";
import type { ExecutorExtension } from "@pivot/extension-api";
import type { PivotExtensionTable } from "@pivot/extension-api/chord";
import { BUILTIN_EXECUTOR_ID } from "./builtin-executor.ts";
import { CoreError } from "./errors.ts";
import type { PivotCoreOptions } from "./options.ts";

// An Executor the core can start work on now.
interface ResolvedExecutor {
  readonly id: string;
  readonly extension: ExecutorExtension;
  readonly description: string;
  readonly model: ModelRef;
}

// What a Ticket stores is an id; this set turns it into an Executor, or into nothing when that Executor is not available
// in this process. Nothing here names an extension: ids and the extension table come from the options.
export interface ExecutorSet {
  readonly defaultId: string;
  // The Executor of a Ticket's input (the stored id, else the default), or undefined when it is not available now.
  of(input: { readonly executor?: string }): ResolvedExecutor | undefined;
  // The id of a Ticket's input, available or not.
  idOf(input: { readonly executor?: string }): string;
  // Every available Executor, the built-in first.
  available(): readonly ResolvedExecutor[];
  // Validates an id a caller asked for; no id means the default. Throws invalid_input for an id that is not available.
  choose(requested: unknown, where: string): string;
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

export function createExecutorSet(options: PivotCoreOptions, builtin: ExecutorExtension | undefined, table: () => PivotExtensionTable): ExecutorSet {
  const entries = options.executors ?? {};
  const defaultId = options.defaultExecutor ?? BUILTIN_EXECUTOR_ID;

  function resolve(id: string): ResolvedExecutor | undefined {
    if (id === BUILTIN_EXECUTOR_ID) {
      return builtin === undefined
        ? undefined
        : { id, extension: builtin, description: builtin.description, model: options.builtinExecutor?.model ?? options.executorModel };
    }
    if (!Object.hasOwn(entries, id)) return undefined;
    const entry = entries[id]!;
    const extension = table().get(entry.extension)?.value;
    if (extension?.kind !== "executor") return undefined;
    return { id, extension, description: entry.description ?? extension.description, model: entry.model ?? options.executorModel };
  }

  const available = (): readonly ResolvedExecutor[] =>
    [BUILTIN_EXECUTOR_ID, ...Object.keys(entries)].flatMap((id) => {
      const found = resolve(id);
      return found === undefined ? [] : [found];
    });

  return {
    defaultId,
    of: (input) => resolve(input.executor ?? defaultId),
    idOf: (input) => input.executor ?? defaultId,
    available,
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
