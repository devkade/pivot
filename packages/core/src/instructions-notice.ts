// Main's instructions change while the Session lives (runtime.ts `applyMainPrompt`, after a prompt file is edited).
// Durable appends a system entry that carries the new text as the `instructions` section, and the provider renders it
// mid-transcript (or folds it into the leading system prompt, for a model that takes no mid-conversation system message).
// A model that already answered several turns under the old text often keeps following it, so this hook appends one
// line to the person's message that the update came with, telling the model which text now holds. A user line, not a
// system one, and appended rather than a message of its own so the message the model answers stays last. Replaying a
// real dev conversation on the dev Main model (deepseek-v4.1-flash, .scratch/hot-reload/notice-eval.md): no notice
// followed the new text 10 of 20 times, the notice as system text 1 of 10, appended to the person's message 20 of 20 on one
// model id; on the id the dev instance actually runs (opencode-go/deepseek-v4.1-flash) the sentence alone moved 3 of 10
// and the sentence plus the new instance context quoted under it 10 of 10, so the notice carries the new text.
//
// `beforeRequest` only: the notice belongs to one request's messages, is never stored, and is rendered identically on
// every later request, so history stays as it is and the provider's prompt cache prefix does not move.
import type { Message, SystemMessage, UserMessage } from "@earendil-works/pi-ai";
import { GenerationTask, hook } from "@earendil-works/pi-durable";
import type { HookRegistration } from "@earendil-works/pi-durable";
import { instructionsUpdatedText } from "./messages.ts";

// The section key Durable gives the agent's instructions (`INSTRUCTIONS_KEY` of pi-durable's agent document).
const INSTRUCTIONS_SECTION = "instructions";

// A system message past the leading one that replaces the instructions section; `null` would remove it, which Pivot
// never writes.
function isInstructionsUpdate(message: Message, index: number): message is SystemMessage {
  if (index === 0 || message.role !== "system") return false;
  return typeof message.sections?.[INSTRUCTIONS_SECTION] === "string";
}

// The part of the instructions Pivot composes from the instance's own files (host prompts.ts `composeLayers`), which is
// what a person edits; the core's own text above it does not change while the Session lives.
const INSTANCE_CONTEXT = "# Instance context";

function instanceContextOf(instructions: string): string | undefined {
  const at = instructions.indexOf(INSTANCE_CONTEXT);
  if (at < 0) return undefined;
  return instructions.slice(at).replace(/\s*<\/instructions>\s*$/, "").trimEnd();
}

export function withInstructionsNotice(messages: readonly Message[]): readonly Message[] {
  if (!messages.some(isInstructionsUpdate)) return messages;
  const next = [...messages];
  messages.forEach((message, index) => {
    if (!isInstructionsUpdate(message, index)) return;
    const at = next.findLastIndex((candidate, k) => k < index && candidate.role === "user");
    if (at < 0) return;
    const context = instanceContextOf((message as SystemMessage).sections?.[INSTRUCTIONS_SECTION] as string);
    const line = `\n\n[pivot] ${instructionsUpdatedText()}${context === undefined ? "" : `\n\n${context}`}`;
    const user = next[at] as UserMessage;
    next[at] = { ...user, content: typeof user.content === "string" ? user.content + line : [...user.content, { type: "text", text: line }] };
  });
  return next;
}

// Registered in Main's bundle only. An Executor's conversation is created with the current text, so it has no
// mid-transcript update to explain.
export function createInstructionsNoticeHook(): HookRegistration {
  return hook(GenerationTask, {
    beforeRequest: (request) => {
      const messages = withInstructionsNotice(request.messages);
      return messages === request.messages ? undefined : { messages };
    },
  });
}
