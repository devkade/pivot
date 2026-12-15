// The text one message was rendered to on its first send attempt, kept for its replays. Status-marker
// rendering follows the loaded view catalogs, so rendering the stored text again on a retry can look for words the
// landed post never carried: the earlier post is not recognised and the same message is posted twice (#699). The plan
// lives in the entry's durable store, so it holds across a configuration reload and a restart.
import type { ExtensionStore, ExtensionStateValue } from "@pivot/extension-api";

/** The key this extension's render plans live under, in its own entry's store. */
export const RENDER_PLANS_KEY = "render-plans";

// A Receipt stays answerable for its own replays until it is answered for good, so the newest plans are kept and the
// oldest cut off, rather than dropping a plan when its send looks settled: a send that landed before a crash still
// needs it in the next process.
const KEPT_PLANS = 64;

/** What each message was rendered to on its first attempt, by the channel's own message id. */
export type RenderPlans = {
  get(messageId: string): Promise<string | undefined>;
  put(messageId: string, rendered: string): Promise<void>;
};

const plansOf = (value: ExtensionStateValue | undefined): Record<string, string> => {
  const plans = value?.plans;
  if (typeof plans !== "object" || plans === null || Array.isArray(plans)) return {};
  return Object.fromEntries(Object.entries(plans).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
};

/**
 * The plans kept in the entry's durable store, cached in memory. Without a store (a messenger built before its entry
 * starts) the cache alone holds them; a store that refuses a write leaves the send itself untouched.
 */
export function renderPlans(store: ExtensionStore | undefined): RenderPlans {
  const memory = new Map<string, string>();
  const remember = (messageId: string, rendered: string): void => {
    memory.delete(messageId);
    memory.set(messageId, rendered);
    for (const old of [...memory.keys()].slice(0, Math.max(0, memory.size - KEPT_PLANS))) memory.delete(old);
  };
  async function get(messageId: string): Promise<string | undefined> {
    const known = memory.get(messageId);
    if (known !== undefined || store === undefined) return known;
    try {
      const stored = plansOf(await store.read(RENDER_PLANS_KEY))[messageId];
      if (stored !== undefined) remember(messageId, stored);
      return stored;
    } catch {
      return undefined;
    }
  }
  async function put(messageId: string, rendered: string): Promise<void> {
    remember(messageId, rendered);
    if (store === undefined) return;
    try {
      await store.commit(RENDER_PLANS_KEY, (current) => {
        const plans = plansOf(current);
        delete plans[messageId];
        plans[messageId] = rendered;
        const names = Object.keys(plans);
        for (const old of names.slice(0, Math.max(0, names.length - KEPT_PLANS))) delete plans[old];
        return { plans };
      });
    } catch {
      // The memory copy still holds the plan for this process, so the retry keeps the same rendering either way.
    }
  }
  return { get, put };
}
