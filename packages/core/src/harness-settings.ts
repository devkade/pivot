// The one place the run policy of every conversation is decided: how its context is compacted, how a failed model request
// is retried, what a failed run does with the inputs behind it. Main's root and each Ticket's Executor conversation read
// the same Harness settings; the only role difference is Main's own compaction override (`mainCompactionOf`), which lives
// on Main's root conversation and which an Executor conversation clears when it is made (ticket-task.ts).
import { DEFAULT_RETRY_POLICY } from "@earendil-works/pi-durable";
import type { CompactionPolicy, CompactionSettings, HarnessSettings, ModelRef } from "@earendil-works/pi-durable";
import type { Models } from "@earendil-works/pi-ai/models";

// Compaction thresholds by the window of the model that reads the conversation (Ultimate's `compactionProfile`,
// server/harness.ts): a large window keeps more room and more recent context verbatim, and starts compacting in the
// background earlier in tokens, so a conversation does not wait for the last 16k of a million. Below 500k Durable's
// defaults stand.
export function compactionProfile(contextWindow: number): Partial<CompactionPolicy> {
  if (contextWindow >= 1_000_000) return { reserveTokens: 32_768, keepRecentTokens: 60_000, backgroundTokens: 131_072 };
  if (contextWindow >= 500_000) return { reserveTokens: 32_768, keepRecentTokens: 40_000, backgroundTokens: 65_536 };
  return {};
}

// The policy every conversation gets from the Harness. The profile is a per-model override Durable looks up by
// `provider/modelId` when a conversation resolves its policy, so it follows the window of the model read at that time. The
// key is matched against the registered models, never split at a slash: a provider id may hold one (`team/provider`).
export function commonPolicy(models: () => Models): HarnessSettings {
  const profiles = new Proxy<Record<string, Partial<CompactionPolicy>>>(
    {},
    {
      get(entries, key) {
        if (typeof key !== "string" || !key.includes("/")) return Reflect.get(entries, key);
        const model = models()
          .getModels()
          .find((candidate) => `${candidate.provider}/${candidate.id}` === key);
        return compactionProfile(model?.contextWindow ?? 0);
      },
    },
  );
  return {
    compaction: { modelOverrides: profiles },
    retry: { ...DEFAULT_RETRY_POLICY },
    afterFailedRun: "keep",
  };
}

// A field of HarnessSettings has one owner: a second setter is a mistake the process must not start with, because
// whichever one won would be a silent choice (p4's `HarnessSettings` rule). The keys with a value count.
export function composeHarnessSettings(owners: Readonly<Record<string, HarnessSettings>>): HarnessSettings {
  const composed: Record<string, unknown> = {};
  const ownerOf = new Map<string, string>();
  for (const [owner, settings] of Object.entries(owners)) {
    for (const [key, value] of Object.entries(settings)) {
      if (value === undefined) continue;
      const first = ownerOf.get(key);
      if (first !== undefined) throw new Error(`HarnessSettings.${key} is set by both "${first}" and "${owner}"; each field has one owner`);
      ownerOf.set(key, owner);
      composed[key] = value;
    }
  }
  return composed as HarnessSettings;
}

// Main's compaction policy as its root conversation stores it. A conversation's general fields rank below the Harness's
// per-model profile (Durable's field-by-field order: the model-specific value beats the general one), so Main's `reserveTokens`
// would lose to the profile of its own model. Written for Main's model it is the conversation's own model entry, which
// ranks first; the person's `modelOverrides` for that model are layered over it. The general fields stay too: a request
// prepared for another model, before a live change of Main's model, is still judged by what the person set.
export function mainCompactionOf(policy: CompactionSettings | undefined, model: ModelRef): CompactionSettings | undefined {
  if (policy === undefined) return undefined;
  const { modelOverrides, ...general } = policy;
  const key = `${model.provider}/${model.modelId}`;
  const given = (fields: Partial<CompactionPolicy> | undefined): Partial<CompactionPolicy> =>
    Object.fromEntries(Object.entries(fields ?? {}).filter(([, value]) => value !== undefined));
  return { ...given(general), modelOverrides: { ...modelOverrides, [key]: { ...given(general), ...given(modelOverrides?.[key]) } } };
}
