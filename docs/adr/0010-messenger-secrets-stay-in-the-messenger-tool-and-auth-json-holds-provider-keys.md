# Messenger secrets stay in the messenger tool's store, and Pivot's auth.json holds only model-provider keys

> **Superseded in part by [ADR 0016](0016-model-logins-and-providers-are-shared-with-pi.md):** the `auth.json` and `providers` half below no longer holds. Model providers and their credentials are Pi's (`~/.pi/agent`), and built-in pi-ai providers are selectable. The messenger half stands.

A messenger's secret (the Discord bot token) stays in the store of the tool that owns it, agent-messenger, and Pivot refers to the bot by its ID. The messenger plugin reads the token on every open through agent-messenger's public `DiscordBotCredentialManager.getCredentials(botId)`, so `settings` holds `botId`, `guildId`, and `channelId` and no credential name. An unregistered bot stops the open with a message that names the fix (`agent-discordbot auth set <token>`) and never prints a token. The READY `me.id` check against `botId` stays. This supersedes the messenger-token half of [ADR 0008](0008-secrets-in-a-pivot-auth-file-with-a-filtered-executor-shell.md).

`~/.pivot/bot/auth.json` keeps Pi's `auth.json` format (`Record<providerId, {type:"api_key", key} | {type:"oauth", ...}>`, mode exactly 0600) and exists only to connect pi-ai model providers. The host loads it into a pi-ai `CredentialStore`, and a provider's key resolves from the entry with the same provider id. No plugin reads it, `HostServices.credential()` is gone, and nothing but a credential goes into it: settings go in `config.json`. Custom providers are defined in `config.json` under `providers` (pi's `models.json` shape without `apiKey`), and `models` chooses the provider and model for the Main Session and for Executors. The host no longer reads `~/.pi/agent/models.json`. A chosen provider or model that is not defined, or a provider with no credential, stops startup with exit code 78 and the settings path (`models.main.provider`), never a value.

The coupling to agent-messenger belongs to the messenger plugin, not the core or the host. The boundary check keeps agent-messenger imports inside that plugin, and rule B7 now forbids the host from using a string literal as an `auth.json` key or a provider id: those ids come only from `config.json`.

## Considered Options

- **Keeping a copy of the bot token in Pivot's `auth.json`** (ADR 0008 and 0009 as shipped): Pivot works after agent-messenger logs out, but two stores hold one secret, and a rotation has to be repeated in both.
- **The bot token in `config.json` or the environment**: breaks the rule that settings hold no secrets and that env must not hold them.
- **Naming a credential in `settings` and resolving it through the host**: it kept the host ignorant of the platform, but it needed a host service whose only user was one plugin, and it left the secret in a second place.

## Consequences

- Accepted: an agent-messenger logout, token rotation, or removal of the bot makes Pivot's next open fail with the register message. Pivot reads the store on each open, so a rotation reaches it at the next reconnect or restart, with no copy to update.
- The plugin SDK offers `OperatorError` for failures whose message is written for the operator. The host logs that message and logs any other error by name only.
- `npm run setup` writes only `config.json` and keeps its other sections; it no longer writes `auth.json` and has no `--credential` option.
- The Executor environment filtering of ADR 0008 is unchanged.
- Model keys are api keys in `auth.json`; `oauth` entries load but a custom provider only uses `api_key`.
- Built-in pi-ai providers are not selectable yet, because a provider must be defined under `providers`.
