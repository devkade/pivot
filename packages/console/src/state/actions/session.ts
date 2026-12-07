// /copy and /session: the newest answer of the open conversation onto the clipboard, and what the page knows of the
// conversation (model, messages, tokens and cost of what it read, its size as the host counts it).

import { conversationParam, viewKey } from "../store.ts";
import type { CompactionStatus, EchoStart, SessionEcho, View } from "../types.ts";
import { announce } from "./connection.ts";
import { type Context, message, setError } from "./context.ts";
import { addEcho, echoOf, putEcho } from "./echo.ts";
import { conversationIn, currentCatalogueModel, sortedEntries, titleOf } from "./selectors.ts";

/** /copy: the newest answer's text, as written (Markdown). */
export async function copyLast(ctx: Context, view: View): Promise<void> {
  const answer = sortedEntries(conversationIn(ctx.state, view)).findLast((entry) => entry.kind === "assistant" && (entry.text ?? "").trim() !== "");
  if (answer?.text === undefined) return setError(ctx, view, "복사할 답이 아직 없습니다");
  try {
    await ctx.copy(answer.text);
    announce(ctx, "마지막 답을 복사했습니다");
  } catch (error) {
    setError(ctx, view, `복사하지 못했습니다: ${message(error)}`);
  }
}

/** The part of /session the page has: counted from the entries it read. */
export function sessionOf(ctx: Context, view: View, start: EchoStart): SessionEcho {
  const conversation = conversationIn(ctx.state, view);
  const entries = sortedEntries(conversation);
  const agent = ctx.state.agents.get(viewKey(view));
  const model = agent?.settings?.model;
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  for (const entry of entries) {
    if (entry.usage === undefined) continue;
    usage.input += entry.usage.input;
    usage.output += entry.usage.output;
    usage.cacheRead += entry.usage.cacheRead;
    usage.cacheWrite += entry.usage.cacheWrite;
    usage.cost += entry.usage.cost;
  }
  const count = (...kinds: string[]) => entries.filter((entry) => kinds.includes(entry.kind)).length;
  return {
    ...start,
    kind: "session",
    who: view.kind === "main" ? "Main" : `Ticket "${titleOf(ctx.state, view)}"`,
    model: model === undefined ? undefined : `${model.provider}/${model.model}`,
    thinkingLevel: agent?.settings?.thinkingLevel,
    messages: { user: count("user", "trigger"), assistant: count("assistant"), tools: count("tool_call") },
    usage,
    partial: conversation.exhausted !== true,
    contextWindow: currentCatalogueModel(agent)?.contextWindow,
  };
}

/** /session: the line at once from what the page read, then the size the host counts. */
export async function showSession(ctx: Context, view: View, start: EchoStart): Promise<void> {
  addEcho(ctx, view, sessionOf(ctx, view, start));
  let read: Pick<SessionEcho, "tokens" | "sizeError">;
  try {
    read = { tokens: (await ctx.client.request<CompactionStatus | null>(`/api/compaction?conversation=${encodeURIComponent(conversationParam(view))}`))?.tokens ?? null };
  } catch (error) {
    read = { sizeError: message(error) };
  }
  const echo = echoOf(ctx, view, start.id);
  if (echo?.kind === "session") putEcho(ctx, view, { ...echo, ...read });
}
