// The text one message was rendered to on its first send attempt, kept for its replays. Status-marker
// rendering follows the loaded view catalogs, so rendering the stored text again on a retry can look for words the
// landed post never carried: the earlier post is not recognised and the same message is posted twice (#699). The plan
// lives in the entry's durable store, so it holds across a configuration reload and a restart.
import { STORE_MAX_BYTES, storeBytes, type ExtensionStore, type ExtensionStateValue } from "@pivot/extension-api";

/** The key this extension's render plans live under, in its own entry's store. */
export const RENDER_PLANS_KEY = "render-plans";

// A Receipt stays answerable for its own replays until its send has answered, so plans are never dropped when a send
// looks settled: a send that landed before a crash still needs its plan in the next process. The cut is by bytes, not by
// count: the entry's store holds one megabyte for all its keys together, and a full store refuses every commit, which
// would leave the newest plan only in memory (#699).
const KEPT_PLANS = 64;

/** One message's first rendering, and whether a send for it has answered. */
type Plan = { readonly text: string; readonly settled?: true };

/** What each message was rendered to on its first attempt, by the channel's own message id. */
export type RenderPlans = {
  get(messageId: string): Promise<string | undefined>;
  put(messageId: string, rendered: string): Promise<void>;
  // The send answered (posted, found landed or gone): its plan may make room for another, unlike a send still in doubt.
  settle(messageId: string): Promise<void>;
};

const bytesOf = (plans: Readonly<Record<string, Plan>>): number => storeBytes({ [RENDER_PLANS_KEY]: { plans } });

const planOf = (value: unknown): Plan | undefined => {
  if (typeof value === "string") return { text: value };
  if (typeof value !== "object" || value === null) return undefined;
  const plan = value as { readonly text?: unknown; readonly settled?: unknown };
  return typeof plan.text === "string" ? { text: plan.text, ...(plan.settled === true ? { settled: true as const } : {}) } : undefined;
};

const plansOf = (value: ExtensionStateValue | undefined): Record<string, Plan> => {
  const raw = value?.plans;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const plans: Record<string, Plan> = {};
  for (const [id, entry] of Object.entries(raw)) {
    const plan = planOf(entry);
    if (plan !== undefined) plans[id] = plan;
  }
  return plans;
};

/**
 * The plans kept in the entry's durable store, cached in memory. Without a store (a messenger built before its entry
 * starts) the cache alone holds them; a store that refuses a write leaves the send itself untouched.
 */
export function renderPlans(store: ExtensionStore | undefined): RenderPlans {
  const memory = new Map<string, Plan>();
  const remember = (messageId: string, plan: Plan | undefined): void => {
    memory.delete(messageId);
    if (plan === undefined) return;
    memory.set(messageId, plan);
    for (const old of [...memory.keys()].slice(0, Math.max(0, memory.size - KEPT_PLANS))) memory.delete(old);
  };
  async function get(messageId: string): Promise<string | undefined> {
    const known = memory.get(messageId);
    if (known !== undefined || store === undefined) return known?.text;
    try {
      const stored = plansOf(await store.read(RENDER_PLANS_KEY))[messageId];
      if (stored !== undefined) remember(messageId, stored);
      return stored?.text;
    } catch {
      return undefined;
    }
  }
  async function write(messageId: string, plan: Plan): Promise<void> {
    remember(messageId, plan);
    if (store === undefined) return;
    try {
      await store.commit(RENDER_PLANS_KEY, (current) => {
        const known = plansOf(current);
        delete known[messageId];
        // The plan just written is kept first. Older plans follow newest first, those whose send is still unanswered
        // before the ones that have answered, while the entry's bytes and the count hold them.
        const kept: Record<string, Plan> = { [messageId]: plan };
        const add = (id: string, older: Plan): void => {
          if (Object.keys(kept).length >= KEPT_PLANS) return;
          const next = { ...kept, [id]: older };
          if (bytesOf(next) <= STORE_MAX_BYTES) kept[id] = older;
        };
        for (const [id, older] of Object.entries(known)) if (older.settled !== true) add(id, older);
        for (const [id, older] of Object.entries(known)) if (older.settled === true) add(id, older);
        return { plans: kept };
      });
    } catch {
      // The memory copy still holds the plan for this process, so the retry keeps the same rendering either way.
    }
  }
  async function settle(messageId: string): Promise<void> {
    const known = memory.get(messageId);
    if (known !== undefined) remember(messageId, { ...known, settled: true });
    if (store === undefined) return;
    try {
      await store.commit(RENDER_PLANS_KEY, (current) => {
        const plans = plansOf(current);
        const plan = plans[messageId];
        if (plan !== undefined) plans[messageId] = { ...plan, settled: true };
        return { plans };
      });
    } catch {
      // A plan left unanswered is only kept longer; the send itself is not affected.
    }
  }
  return {
    get,
    put: (messageId, rendered) => write(messageId, { text: rendered }),
    settle,
  };
}
