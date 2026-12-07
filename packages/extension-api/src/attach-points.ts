import type { AgentAPI } from "./agent-api.ts";
import type { ChannelAPI } from "./channel-api.ts";
import type { ExecutorAPI } from "./extension.ts";
import type { CompletionJudge, StartJudge } from "./judges.ts";
import type { TriggerAPI } from "./trigger-api.ts";
import type { WatchdogFactory } from "./watchdog-reader.ts";
import type { WebhookAPI } from "./webhook-api.ts";

// One list: the settings schema (`provides`), the composer's tables and the contract tests derive from it
// (sketch.ts; structure 01 answers 9-12). Every other file imports these three from here, so a rename stays
// mechanical.
export const ATTACH_POINTS = ["trigger", "channel", "webhook", "executor", "agent"] as const;
export type AttachPoint = (typeof ATTACH_POINTS)[number];

// What `create` returns: only what the package implements. An entry's `provides` (config.ts) selects among the
// five below; `start`/`completion` are never gated by `provides` (09's judge slots, one decider each, never a
// race). `watchdog` is transitional only: it carries today's Watchdog unchanged until issue 14 deletes
// `extensions/watchdog` and moves its detection rules into the outside Watchdog (.scratch/watchdog/spec.md,
// structure 01 answer 6).
export interface ExtensionAPIs {
  readonly trigger?: TriggerAPI;
  readonly channel?: ChannelAPI;
  readonly webhook?: WebhookAPI;
  readonly executor?: ExecutorAPI;
  readonly agent?: AgentAPI;
  readonly start?: StartJudge;
  readonly completion?: CompletionJudge;
  readonly watchdog?: WatchdogFactory;
}
