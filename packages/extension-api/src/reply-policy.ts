// A Main agent contribution limited to a single reply suggestion.
import type { ReplyPolicy } from "./agent-api.ts";
import { obj } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition } from "./definition.ts";

/** Stable name for resolving the active policy from the current Durable snapshot. */
export const REPLY_POLICY_NAME = "pivot.reply-policy";

/** Register a Main-only policy without giving the callback host services or tools. */
export function defineReplyPolicy(replyPolicy: ReplyPolicy) {
  return definePivotExtensionDefinition({
    singleton: REPLY_POLICY_NAME,
    settingsSchema: obj({}),
    create: () => ({ agent: { kind: "agent", scope: "main", durable: { name: REPLY_POLICY_NAME, replyPolicy } } }),
  });
}
