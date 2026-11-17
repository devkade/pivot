// Main's instructions change while the Session lives (runtime.ts `applyMainPrompt`, after a prompt file is edited).
// Durable appends a system entry that carries the new text as the `instructions` section, and the provider renders it
// mid-transcript. A model that already answered several turns under the old text often keeps following it, so this hook
// puts one sentence right after every such update telling it which text now holds.
//
// `beforeRequest` only: the notice belongs to one request's messages, is never stored, and is rendered identically on
// every later request, so history stays as it is and the provider's prompt cache prefix does not move.
import type { Message, SystemMessage } from "@earendil-works/pi-ai";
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

export function withInstructionsNotice(messages: readonly Message[]): readonly Message[] {
  if (!messages.some(isInstructionsUpdate)) return messages;
  const text = instructionsUpdatedText();
  return messages.flatMap<Message>((message, index) =>
    isInstructionsUpdate(message, index) ? [message, { role: "system", content: text, timestamp: message.timestamp }] : [message],
  );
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
