import { OperatorError } from "@pivot/extension-api";
import { DiscordBotCredentialManager } from "agent-messenger/discordbot";

export type BotTokenSource = (botId: string) => Promise<string>;

// The bot token lives only in agent-messenger's own store. It is read there on every open, so a rotation or logout in
// agent-messenger reaches Pivot at its next open. `configDir` is for tests; the default is agent-messenger's own.
export function agentMessengerTokenSource(configDir?: string): BotTokenSource {
  return async (botId) => {
    let token: string | undefined;
    try {
      token = (await new DiscordBotCredentialManager(configDir).getCredentials(botId))?.token;
    } catch {
      // The reader's message can quote the store's content, so it is dropped.
    }
    if (token === undefined || token === "") {
      throw new OperatorError(`discord messenger: bot ${botId} is not registered with agent-messenger; register it with: agent-discordbot auth set <token>`);
    }
    return token;
  };
}
