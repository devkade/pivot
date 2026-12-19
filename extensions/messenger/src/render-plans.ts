// The text one message was rendered to on its first send attempt, kept for its replays. Status-marker
// rendering follows the loaded view catalogs, so rendering the stored text again on a retry can look for words the
// landed post never carried: the earlier post is not recognised and the same message is posted twice (#699). The plan
// lives in the entry's durable store, so it holds across a configuration reload and a restart.
import { StoreRefusal, type ExtensionStore, type ExtensionStateValue } from "@pivot/extension-api";

/** The key this extension's render plans live under, in its own entry's store. */
export const RENDER_PLANS_KEY = "render-plans";

// Only answered sends may be evicted. Pending sends are bounded by the entry's byte limit.
const KEPT_SETTLED = 64;

/** One message's first rendering, and whether a send for it has answered. */
type Plan = { readonly text: string; readonly settled?: boolean };

/** What each message was rendered to on its first attempt, by the channel's own message id. */
export type RenderPlans = {
  get(messageId: string): Promise<string | undefined>;
  put(messageId: string, rendered: string): Promise<void>;
  // The send answered (posted, found landed or gone): its plan may make room for another, unlike a send still in doubt.
  settle(messageId: string): Promise<void>;
};

const planOf = (value: unknown): Plan | undefined => {
  if (typeof value === "string") return { text: value };
  if (typeof value !== "object" || value === null) return undefined;
  const plan = value as { readonly text?: unknown; readonly settled?: unknown };
  return typeof plan.text === "string" ? { text: plan.text, ...(typeof plan.settled === "boolean" ? { settled: plan.settled } : {}) } : undefined;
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

/** Use memory alone before start. Once started, only a committed rendering can authorise a post. */
export function renderPlans(store: ExtensionStore | undefined): RenderPlans {
  let memory: Record<string, Plan> = {};
  async function get(messageId: string): Promise<string | undefined> {
    const plans = store === undefined ? memory : plansOf(await store.read(RENDER_PLANS_KEY));
    return plans[messageId]?.text;
  }
  async function put(messageId: string, text: string): Promise<void> {
    const insert = (plans: Record<string, Plan>, keep: number) => {
      // Reserve the settled flag now so answering a send never needs more space.
      const existing = plans[messageId];
      if (existing !== undefined && existing.text !== text) throw new Error("discord messenger: first rendering changed during send");
      const next: Record<string, Plan> = { [messageId]: existing ?? { text, settled: false } };
      for (const [id, plan] of Object.entries(plans)) {
        if (id === messageId) continue;
        if (plan.settled && keep-- <= 0) continue;
        next[id] = plan;
      }
      return next;
    };
    if (store === undefined) {
      memory = insert(memory, KEPT_SETTLED);
      return;
    }
    // The byte limit includes other keys. Let the store measure it atomically and retry without answered plans.
    const save = (keep: number) => store.commit(RENDER_PLANS_KEY, current => ({ plans: insert(plansOf(current), keep) }));
    try {
      await save(KEPT_SETTLED);
    } catch (error) {
      if (!(error instanceof StoreRefusal && error.reason === "too-large")) throw error;
      await save(0);
    }
  }
  async function settle(messageId: string): Promise<void> {
    const mark = (plans: Record<string, Plan>) => {
      const plan = plans[messageId];
      if (plan !== undefined) plans[messageId] = { ...plan, settled: true };
      return plans;
    };
    if (store === undefined) {
      mark(memory);
      return;
    }
    try {
      await store.commit(RENDER_PLANS_KEY, current => ({ plans: mark(plansOf(current)) }));
    } catch {
      // A plan left unanswered is only kept longer; the send itself is not affected.
    }
  }
  return { get, put, settle };
}
