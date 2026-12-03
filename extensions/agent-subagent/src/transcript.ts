import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Cursor, EntryId, EntryRecord, ToolExecutionApi } from "@earendil-works/pi-durable";

const PAGE = 200;

export async function entriesOf(api: ToolExecutionApi, conversationId: ConversationId, context: Context): Promise<EntryRecord[]> {
  const all: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  for (;;) {
    const page = await api.commit((tx) => tx.scanEntries({ conversationId, order: "ascending" }, PAGE, cursor), context);
    all.push(...page.items);
    if (page.next === undefined || page.items.length === 0) return all;
    cursor = page.next;
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: "text"; text: string } => typeof part === "object" && part !== null && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

export function answerText(entries: readonly EntryRecord[], answer: EntryId | undefined): string {
  const assistant = entries.filter((entry) => entry.kind === "pi.assistant");
  const entry = assistant.find((candidate) => candidate.id === answer) ?? assistant.at(-1);
  return (entry?.model ?? [])
    .filter((message) => message.role === "assistant")
    .map((message) => textOf(message.content))
    .join("\n")
    .trim();
}

export function userTexts(entries: readonly EntryRecord[]): string[] {
  const texts: string[] = [];
  for (const entry of entries) {
    if (entry.kind !== "pi.user") continue;
    for (const message of entry.model ?? []) {
      if (message.role === "user") texts.push(textOf(message.content));
    }
  }
  return texts.filter((text) => text.trim() !== "");
}

export interface ToolResultText {
  readonly toolName: string;
  readonly isError: boolean;
  readonly text: string;
  readonly details?: unknown;
}

export function toolResults(entries: readonly EntryRecord[]): ToolResultText[] {
  const results: ToolResultText[] = [];
  for (const entry of entries) {
    if (entry.kind !== "pi.tool-result") continue;
    for (const message of entry.model ?? []) {
      if (message.role !== "toolResult") continue;
      results.push({ toolName: message.toolName, isError: message.isError === true, text: textOf(message.content), details: message.details });
    }
  }
  return results;
}
