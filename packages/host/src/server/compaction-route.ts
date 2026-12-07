import { COMPACT_INSTRUCTIONS_MAX, type ConversationRef } from "@pivot/core";
import { type Args, BOUNDS, conversationOfString, optionalTextField, textField } from "./request-fields.ts";

// The three compaction routes a person drives (the console's /compact command, or curl): read a conversation's size and
// running compactions, ask for one now, and stop a running one. request.ts folds these into its Request union.

export type CompactionRequest =
  | { readonly kind: "compaction"; readonly conversation: ConversationRef }
  | { readonly kind: "compact"; readonly conversation: ConversationRef; readonly requestId: string; readonly instructions?: string }
  | { readonly kind: "abort-compaction"; readonly conversation: ConversationRef };

// A body's conversation: absent is Main, as the core's default.
const bodyConversation = (body: Args): ConversationRef => (body.conversation === undefined ? "main" : conversationOfString(typeof body.conversation === "string" ? body.conversation : undefined));

/** The request a compaction path names, or `undefined` for any other path or method. */
export function compactionRoute(method: string, path: string, query: URLSearchParams, body: Args): CompactionRequest | undefined {
  if (method === "GET" && path === "/api/compaction") return { kind: "compaction", conversation: conversationOfString(query.get("conversation") ?? "main") };
  if (method !== "POST") return undefined;
  if (path === "/api/compaction/abort") return { kind: "abort-compaction", conversation: bodyConversation(body) };
  if (path !== "/api/compaction") return undefined;
  const instructions = optionalTextField(body, "instructions", COMPACT_INSTRUCTIONS_MAX);
  return {
    kind: "compact",
    conversation: bodyConversation(body),
    requestId: textField(body, "requestId", BOUNDS.id),
    ...(instructions === undefined ? {} : { instructions }),
  };
}
