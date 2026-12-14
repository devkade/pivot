import type { Api, Model } from "@earendil-works/pi-ai";
import { GenerationTask, hook, type HookApi, type HookRegistration } from "@earendil-works/pi-durable";
import type { Runtime } from "./runtime-context.ts";

// Main's requests ask Anthropic for the one-hour prompt cache; the Executors' keep whatever pi-ai gives them (five minutes).
//
// Main's context is the one that grows, and its requests come far apart (a person's message, a Report). A request more
// than five minutes after the previous one writes the whole context again at the write price; the one-hour write costs
// 1.6 times the five-minute one, so it pays for gaps of five to sixty minutes. `HarnessSettings.stream.cacheRetention:
// "long"` would give it to every Executor as well. The measurements are in issue #135.
//
// pi-ai builds the payload with its own `cache_control` markers: `{ type: "ephemeral" }`, plus `ttl: "1h"` under
// `cacheRetention: "long"`. This adds the `ttl` to those markers and changes nothing else. It leaves the payload alone when
// pi-ai placed no marker (`cacheRetention: "none"`) and when any marker already names a `ttl`, because Anthropic wants a
// longer TTL before a shorter one and a request that mixes them was built on purpose. A model that declares
// `compat.supportsLongCacheRetention: false` in Pi's `models.json` keeps the short cache, the switch pi-ai's own "long"
// honours.
const LONG_TTL = "1h";

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// The blocks a marker can sit on: the request itself, `system`, `tools`, and each message's content blocks. Nothing inside
// a block is read, so a tool call's own arguments are never taken for a marker.
function breakpoints(payload: Plain): Plain[] {
  const blocks = (value: unknown): Plain[] => (Array.isArray(value) ? value.filter(isPlain) : []);
  const messages = blocks(payload.messages).flatMap((message) => blocks(message.content));
  return [payload, ...blocks(payload.tools), ...blocks(payload.system), ...messages];
}

function withLongTtl(payload: Plain): Plain | undefined {
  const markers = breakpoints(payload).map((block) => block.cache_control).filter(isPlain);
  if (markers.length === 0 || markers.some((marker) => marker.type !== "ephemeral" || marker.ttl !== undefined)) return undefined;
  const long = (block: unknown): unknown =>
    isPlain(block) && isPlain(block.cache_control) ? { ...block, cache_control: { ...block.cache_control, ttl: LONG_TTL } } : block;
  const blocks = (value: unknown): unknown => (Array.isArray(value) ? value.map(long) : value);
  const next: Plain = { ...payload };
  if ("tools" in next) next.tools = blocks(next.tools);
  if ("system" in next) next.system = blocks(next.system);
  if (Array.isArray(next.messages)) next.messages = next.messages.map((message) => (isPlain(message) && "content" in message ? { ...message, content: blocks(message.content) } : message));
  return long(next) as Plain;
}

// What `beforeProviderRequest` returns for one request: the payload with the one-hour marker, or undefined to leave it.
export function longCachePayload(request: { readonly model: Model<Api>; readonly payload: unknown }): { readonly payload: unknown } | undefined {
  if (request.model.api !== "anthropic-messages" || !isPlain(request.payload)) return undefined;
  if ((request.model as Model<"anthropic-messages">).compat?.supportsLongCacheRetention === false) return undefined;
  const payload = withLongTtl(request.payload);
  return payload === undefined ? undefined : { payload };
}

/** Repair empty Anthropic tool errors on each request, including replay of old history. */
export function toolErrorHook(): HookRegistration {
  return hook(GenerationTask, {
    beforeProviderRequest({ model, payload }) {
      if (model.api !== "anthropic-messages" || !isPlain(payload) || !Array.isArray(payload.messages)) return undefined;
      let changed = false;
      const messages = payload.messages.map((message: unknown) => {
        if (!isPlain(message) || message.role !== "user" || !Array.isArray(message.content)) return message;
        const content = message.content.map((block: unknown) => {
          if (!isPlain(block) || block.type !== "tool_result" || block.is_error !== true) return block;
          if (!(typeof block.content === "string" && !block.content.trim()) && !(Array.isArray(block.content) && !block.content.length)) return block;
          changed = true;
          return { ...block, content: "Tool failed without output." };
        });
        return { ...message, content };
      });
      return changed ? { payload: { ...payload, messages } } : undefined;
    },
  });
}

// Durable gives a child or a fork of Main the extension it was made with, so the hook asks whose request this is.
export function createMainCacheHook(runtimeOf: () => Runtime): HookRegistration {
  return hook(GenerationTask, {
    beforeProviderRequest: (request: { readonly model: Model<Api>; readonly payload: unknown }, api: HookApi) =>
      api.conversationId === runtimeOf().root.id ? longCachePayload(request) : undefined,
  });
}
