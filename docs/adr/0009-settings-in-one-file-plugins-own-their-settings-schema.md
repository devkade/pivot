# Settings live in one file, and each plugin owns its settings schema

Pivot reads every deployment value (the instance name, platform IDs, which credential to use, which entry a Watchdog notifies) from one file, `~/.pivot/bot/config.json`, beside `auth.json`. The only override is the file's path, through `PIVOT_CONFIG`. Entries are keyed by an id and name the plugin package that serves them; each package exports a `pivotPlugin` definition whose pi-schema settings schema the host uses to validate that entry's `settings` before the plugin sees them. The core, the plugin SDK, and the host name no plugin and no platform field, and a boundary check enforces it. A secret never enters the file: a setting only names a credential in `auth.json` ([ADR 0008](0008-secrets-in-a-pivot-auth-file-with-a-filtered-executor-shell.md)), and the host hands the value to the plugin through `HostServices.credential(name)`.

Startup is strict. An unknown key, a wrong type, a missing package, a package without a `pivotPlugin` export, or a settings schema that declares a property named `token`, `secret`, `password`, or `apiKey` stops Pivot with exit code 78 and a message that names the JSON path (`plugins.discord.settings.channelId`) and never the value. Deployment values have no defaults; tunable policy values keep documented defaults. Each messenger's `setup` reads the bot token from agent-messenger's credential file, checks through the platform that the token is a bot token for the chosen bot, lists the servers and channels to choose from, and returns the credential and settings, which the host writes into `auth.json` (0600) and the entry.

## Considered Options

- **Secrets in the environment, with `${VAR}` substitution in the file**: familiar, but it breaks ADR 0008, and the environment reaches Executor shells.
- **Values compiled into the host (what `main.ts` did)**: nothing to validate, but each deployment edits source, and the host imports every plugin by name.
- **Layered scopes, hot reload of the file, JSON5, `$include`**: they solve problems of tools run in many repositories. Pivot is one daemon with one file, and a restart is cheap.
- **Dropping a bad plugin and running on**: a Pivot without its messenger or Executor hides the failure; stopping with the path is clearer.
- **The host importing each plugin's TypeScript types to validate**: couples the host to every plugin; a schema supplied by the plugin keeps the host generic.

## Consequences

- Adding a plugin is a new entry, with no host edit. The host reaches a package only through `import()` of the entry's `package` string.
- `HostServices` is the whole surface a plugin gets from the host: `instance`, `entryId`, `agentDir`, `credential(name)`, `messenger(entryId)` (for example to ask for a home Thread), and `clock`. There is no accessor for the config tree.
- `npm run check:deps` enforces rules B1 to B7; the loader enforces B8 (no secret-shaped settings).
- Two running entries of one plugin are not supported yet, and the file is read once at startup.
