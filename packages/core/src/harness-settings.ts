// The one place the run policy of every conversation is decided: how its context is compacted, how a failed model request
// is retried, what a failed run does with the inputs behind it. Main's root and each Ticket's Executor conversation read
// the same Harness settings; the only role difference is Main's own compaction override (`mainCompactionOf`), which lives
// on Main's root conversation and which an Executor conversation clears when it is made (ticket-task.ts).
import { DEFAULT_COMPACTION_POLICY, DEFAULT_RETRY_POLICY } from "@earendil-works/pi-durable";
import type { CompactionPolicy, CompactionSettings, HarnessSettings, ModelRef } from "@earendil-works/pi-durable";
import type { Models } from "@earendil-works/pi-ai/models";

/**
 * Main's compaction as a person configures it: Durable's own fields, plus the start of background compaction as a percent
 * of the window of the model that reads Main (`backgroundPercent`). Pivot resolves the percent into Durable's
 * `backgroundTokens` for whatever window Main reads with (`mainCompactionOf`), so it follows a change of model.
 */
export type MainCompactionPolicy = CompactionSettings & {
  /** Percent of the reading model's context window at which background compaction starts. */
  readonly backgroundPercent?: number;
};

// Compaction thresholds by the window of the model that reads the conversation (Ultimate's `compactionProfile`,
// server/harness.ts): a large window keeps more room and more recent context verbatim, and starts compacting in the
// background earlier in tokens, so a conversation does not wait for the last 16k of a million. Below 500k Durable's
// defaults stand.
export function compactionProfile(contextWindow: number): Partial<CompactionPolicy> {
  if (contextWindow >= 1_000_000) return { reserveTokens: 32_768, keepRecentTokens: 60_000, backgroundTokens: 131_072 };
  if (contextWindow >= 500_000) return { reserveTokens: 32_768, keepRecentTokens: 40_000, backgroundTokens: 65_536 };
  return {};
}

// The registered model whose `provider/modelId` key is `key`, or undefined for a model the registry does not know. The key
// is never split at a slash: a provider id may hold one (`team/provider`).
function modelOf(models: Models, key: string): { contextWindow?: number } | undefined {
  return models.getModels().find((candidate) => `${candidate.provider}/${candidate.id}` === key);
}

/**
 * The context window the registry gives `model`, or undefined when it knows no such model: the number every window-relative
 * setting is a percent of.
 */
export function contextWindowOf(models: Models, model: ModelRef): number | undefined {
  return modelOf(models, `${model.provider}/${model.modelId}`)?.contextWindow;
}

// The policy every conversation gets from the Harness. The profile is a per-model override Durable looks up by
// `provider/modelId` when a conversation resolves its policy, so it follows the window of the model read at that time.
export function commonPolicy(models: () => Models): HarnessSettings {
  const profiles = new Proxy<Record<string, Partial<CompactionPolicy>>>(
    {},
    {
      get(entries, key) {
        if (typeof key !== "string" || !key.includes("/")) return Reflect.get(entries, key);
        return compactionProfile(modelOf(models(), key)?.contextWindow ?? 0);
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

// Durable's `backgroundTokens` for a start at `percent` of `contextWindow`: blocking compaction begins at
// `contextWindow - reserveTokens` and background compaction starts that many tokens below it, so a percent of the window
// means the same thing on every model while a token count does not. `keepRecentTokens` is what a summary keeps verbatim,
// and Durable compacts nothing before the context holds that much, so the start never falls inside it either.
function backgroundTokensAt(percent: number, contextWindow: number, reserveTokens: number, keepRecentTokens: number): number {
  const blocking = contextWindow - reserveTokens;
  return insideWindow(blocking - Math.round((contextWindow * percent) / 100), blocking - keepRecentTokens);
}

// `backgroundTokens` kept where a background run can still start: from 0 (no background compaction, Durable's own way of
// turning it off) up to the point where it would start with no recent context left to keep. So whichever way a person names
// the start, for a window too small to hold the number they wrote the compaction still starts where it can free something,
// never at a conversation's first token.
function insideWindow(backgroundTokens: number, latest: number): number {
  return Math.min(Math.max(backgroundTokens, 0), Math.max(latest, 0));
}

// `general` with the percent resolved for `contextWindow`: the field Durable reads, and nothing of Pivot's own (`Durable`
// never sees `backgroundPercent`). The reserve and the recent context the floor is computed from are the ones Durable will
// use for Main's model, so an unset field takes the profile's value the way Durable resolves it. Without a known window a
// percent cannot be resolved and is dropped, leaving Durable's defaults in its place.
function withBackgroundTokens(general: Partial<CompactionPolicy> & { readonly backgroundPercent?: number }, contextWindow: number | undefined): Partial<CompactionPolicy> {
  const { backgroundPercent, ...fields } = general;
  if (contextWindow === undefined || contextWindow <= 0) return fields;
  const profile = compactionProfile(contextWindow);
  const reserveTokens = fields.reserveTokens ?? profile.reserveTokens ?? DEFAULT_COMPACTION_POLICY.reserveTokens;
  const keepRecentTokens = fields.keepRecentTokens ?? profile.keepRecentTokens ?? DEFAULT_COMPACTION_POLICY.keepRecentTokens;
  if (backgroundPercent !== undefined) {
    return { ...fields, backgroundTokens: backgroundTokensAt(backgroundPercent, contextWindow, reserveTokens, keepRecentTokens) };
  }
  if (fields.backgroundTokens === undefined) return fields;
  return { ...fields, backgroundTokens: insideWindow(fields.backgroundTokens, contextWindow - reserveTokens - keepRecentTokens) };
}

// Main's compaction policy as its root conversation stores it. A conversation's general fields rank below the Harness's
// per-model profile (Durable's field-by-field order: the model-specific value beats the general one), so Main's `reserveTokens`
// would lose to the profile of its own model. Written for Main's model it is the conversation's own model entry, which
// ranks first; the person's `modelOverrides` for that model are layered over it. The general fields stay too: a request
// prepared for another model, before a live change of Main's model, is still judged by what the person set.
// `contextWindow` is the window of `model` (contextWindowOf): the percent a person set is resolved against it here, so the
// policy that is stored names tokens and the same percent follows Main to a model of another window.
export function mainCompactionOf(policy: MainCompactionPolicy | undefined, model: ModelRef, contextWindow?: number): CompactionSettings | undefined {
  if (policy === undefined) return undefined;
  const { modelOverrides, ...general } = policy;
  const key = `${model.provider}/${model.modelId}`;
  const given = (fields: Partial<CompactionPolicy> | undefined): Partial<CompactionPolicy> =>
    Object.fromEntries(Object.entries(fields ?? {}).filter(([, value]) => value !== undefined));
  const resolved = given(withBackgroundTokens(general, contextWindow));
  const overrides = given(modelOverrides?.[key]);
  const effective = withBackgroundTokens({ ...general, ...overrides }, contextWindow);
  return { ...resolved, modelOverrides: { ...modelOverrides, [key]: { ...given(effective), ...overrides } } };
}
