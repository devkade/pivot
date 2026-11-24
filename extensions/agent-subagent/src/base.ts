import type { Context } from "@earendil-works/chord";
import type { ConversationId, JsonObject, ToolExecutionApi, ToolExecutionResult, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { snapshotTree } from "./change.ts";
import { REVIEW_TOOL } from "./ledger.ts";
import { entriesOf, toolResults, type ToolResultText } from "./transcript.ts";

const BASE_KEY = "base";

// allow-comment: a pi-durable beforeTool hook has no cwd and cannot commit; only a wrapped tool sees the directory and persists through its result
// Read-only tools are left out: nothing they do changes the tree.
export const BASE_WRAPPED_TOOLS = ["bash", "write", "edit", "codemode", "delegate", REVIEW_TOOL] as const;

export function baseOf(results: readonly ToolResultText[]): string | undefined {
  for (const result of results) {
    const details = result.details;
    if (typeof details !== "object" || details === null || !(BASE_KEY in details)) continue;
    const tree = (details as Record<string, unknown>)[BASE_KEY];
    if (typeof tree === "string" && tree !== "") return tree;
  }
  return undefined;
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function recordedBase(api: ToolExecutionApi, context: Context): Promise<string | undefined> {
  return baseOf(toolResults(await entriesOf(api, api.conversationId, context)));
}

export function baseWraps(): Wrap<ToolRegistration>[] {
  const taken = new Map<ConversationId, Promise<{ tree: string; record: boolean } | null>>();

  const settle = async (api: ToolExecutionApi, context: Context): Promise<{ tree: string; record: boolean } | null> => {
    const cwd = api.env?.cwd;
    if (cwd === undefined) return null;
    const earlier = await recordedBase(api, context);
    if (earlier !== undefined) return { tree: earlier, record: false };
    const tree = await snapshotTree(cwd);
    return tree === undefined ? null : { tree, record: true };
  };

  return BASE_WRAPPED_TOOLS.map((tool) => ({
    tool,
    wrap: (inner: ToolRegistration): ToolRegistration => ({
      ...inner,
      async execute(args: unknown, api: ToolExecutionApi, context: Context) {
        const known = taken.get(api.conversationId);
        if (known !== undefined) {
          await known;
          return inner.execute(args, api, context);
        }
        const mine = settle(api, context);
        taken.set(api.conversationId, mine);
        const found = await mine;
        let result: ToolExecutionResult;
        try {
          result = await inner.execute(args, api, context);
        } catch (error) {
          if (found?.record === true) taken.delete(api.conversationId);
          throw error;
        }
        if (found === null || !found.record) return result;
        if (result.details !== undefined && !isPlainObject(result.details)) {
          taken.delete(api.conversationId);
          return result;
        }
        return { ...result, details: { ...(result.details ?? {}), [BASE_KEY]: found.tree } };
      },
    }),
  }));
}
