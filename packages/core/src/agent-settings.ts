// The model and thinking level of one conversation, as Durable resolves them for its next request, and the one call that
// changes them. Read only by the host's HTTP server; nothing here reaches a model prompt.
import { configure } from "@earendil-works/pi-durable";
import type { AgentChange, Conversation } from "@earendil-works/pi-durable";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { AgentChangeInput, AgentSettings, ConversationRef } from "./api.ts";
import { conversationOf, validConversationRef } from "./conversations.ts";
import { CTX } from "./ctx.ts";
import { CoreError } from "./errors.ts";
import { contextWindowOf, mainCompactionOf } from "./harness-settings.ts";
import type { Runtime } from "./runtime-context.ts";

/**
 * The thinking levels a conversation or a Ticket may name, in Pi's own order. The settings file's list is the host's
 * (config.ts); the core does not import the host, so the same levels are named here once (`scripts/checks/check-deps.ts` records
 * the copy).
 */
export const THINKING_LEVELS: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Whether a caller's value is one of `THINKING_LEVELS`: Durable stores a thinking level verbatim, so it is checked here. */
export const isThinkingLevel = (value: unknown): value is ModelThinkingLevel => typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

// The host's HTTP server validates its own arguments; this guards the js caller that is not one.
function validate(input: AgentChangeInput): void {
  const valid = typeof input === "object" && input !== null;
  const model = valid ? input.model : undefined;
  const thinkingLevel = valid ? input.thinkingLevel : undefined;
  const modelOk = model === undefined || model === null || (typeof model.provider === "string" && nonEmpty(model.provider) && typeof model.model === "string" && nonEmpty(model.model));
  const levelOk = thinkingLevel === undefined || thinkingLevel === null || THINKING_LEVELS.includes(thinkingLevel);
  if (!valid || !modelOk || !levelOk) {
    throw new CoreError("invalid_input", "setAgent: conversation, a {provider, model} or null, and a thinking level or null are required");
  }
}

async function settingsOf(conversation: Conversation): Promise<AgentSettings> {
  const agent = await conversation.agent(CTX);
  return {
    ...(agent.model === undefined ? {} : { model: { provider: agent.model.provider, model: agent.model.modelId } }),
    thinkingLevel: agent.thinkingLevel,
  };
}

// What the conversation's next request would ask for: `undefined` for a Ticket whose Executor conversation does not exist.
export async function readAgentSettings(rt: Runtime, ref: ConversationRef): Promise<AgentSettings | undefined> {
  const conversation = await conversationOf(rt, ref, "agent");
  return conversation === undefined ? undefined : settingsOf(conversation);
}

// Writes only the fields the call names; `null` clears one, an absent one changes nothing.
export async function setAgent(rt: Runtime, input: AgentChangeInput): Promise<AgentSettings> {
  validate(input);
  const ref = validConversationRef(input.conversation, "setAgent");
  const conversation = await conversationOf(rt, ref, "setAgent");
  // A Ticket's Executor conversation exists from its first period's start phase; until then there is nothing to configure.
  if (conversation === undefined) throw new CoreError("unavailable", "setAgent: the Ticket's Executor conversation does not exist yet");
  const model = input.model === undefined || input.model === null ? input.model : { provider: input.model.provider, modelId: input.model.model };
  const models = typeof rt.options.models === "function" ? rt.options.models() : rt.options.models;
  // Main's compaction override is stored promoted to Main's model (`mainCompactionOf`): a new model needs it again, or the
  // Harness's profile for that model would outrank what the person set. An Executor conversation holds no override. The
  // settings file owns that override, so its `backgroundPercent` is resolved for the window of the model Main reads next
  // rather than carried over as the token count it once meant; a stored policy stands in when the file names none.
  const policy =
    ref !== "main" || model === undefined || model === null ? undefined : (rt.options.compaction ?? (await conversation.agent(CTX)).compaction);
  const promoted = policy === undefined || model === undefined || model === null ? undefined : mainCompactionOf(policy, model, contextWindowOf(models, model));
  const change: AgentChange = {
    ...(model === undefined ? {} : { model }),
    ...(input.thinkingLevel === undefined ? {} : { thinkingLevel: input.thinkingLevel }),
    ...(promoted === undefined ? {} : { compaction: promoted }),
  };
  if (Object.keys(change).length > 0) await rt.harness.commit((tx) => configure(tx, conversation.id, change), CTX);
  return settingsOf(conversation);
}
