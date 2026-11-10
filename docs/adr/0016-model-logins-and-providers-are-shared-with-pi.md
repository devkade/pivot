# Model logins and providers are shared with Pi

> **Supersedes in part [ADR 0008](0008-secrets-in-a-pivot-auth-file-with-a-filtered-executor-shell.md) and [ADR 0010](0010-messenger-secrets-stay-in-the-messenger-tool-and-auth-json-holds-provider-keys.md)**, and the `auth.json` symlinks of [ADR 0012](0012-one-pivot-home-moves-a-whole-instance-so-prod-dev-and-lab-never-share-state.md). The operator's call on 2026-11-10: logging out of Pi is not something that happens, so a second login is the larger cost.

The host opens Pi's model registry, pi-coding-agent's `ModelRuntime`, with Pi's defaults: Pi's `auth.json` and `models.json` under `~/.pi/agent` (`PI_CODING_AGENT_DIR` moves both), plus pi-ai's built-in providers. A provider is one Pi knows, and its credential is a login in Pi's `auth.json` or a key in Pi's `models.json`. `config.json` keeps every setting and still chooses the model for the Main Session and for Executors (`models`, an Executor entry's `model`, `executors.builtin.model`) by Pi's provider and model ids. It no longer defines providers: a settings file with a `providers` section stops startup with exit 78 and says where they went. Pi's `SettingsManager` is not used; settings stay in one file ([ADR 0009](0009-settings-in-one-file-plugins-own-their-settings-schema.md)).

The registry is opened offline (no catalog is fetched) and reads Pi's `models.json` once, at start; a credential is read when it is used, so a login or a token refresh Pi stores later reaches a running Pivot without a restart (`packages/host/test/models.test.ts`). A `models.json` Pi cannot load stops startup with a message that does not quote the file, because the file can hold a literal key.

## Considered Options

- **Pivot's own `auth.json`** (ADR 0008, as shipped): survives a Pi logout, but every provider needs a second login and a second copy of its key, OAuth refreshes are not written back (the store was in memory), and only OpenAI-compatible providers defined in `config.json` were selectable.
- **`ModelRuntime` over Pivot's own `auth.json`**: built-in providers and OAuth with a separate login; keeps the second login the operator does not want.
- **pi-ai's built-in catalog without pi-coding-agent**: lighter, but re-implements Pi's credential file, its locking and refresh, and the `models.json` reader.

## Consequences

- Accepted: `pi /logout` of a provider, or removing it from Pi's `models.json`, stops Pivot's next start at `check-config`/startup (exit 78, naming the settings path). A running Pivot fails its next model call for that provider.
- Accepted, unchanged from ADR 0008 and 0012: an Executor shell runs as the same OS user and can read `~/.pi/agent/auth.json`. The Executor's filtered environment (ADR 0008) stands; no Pi path or key is added to it.
- prod, dev and lab share Pi's logins, as they shared prod's `auth.json` through symlinks before. Separate keys per environment would now need separate `PI_CODING_AGENT_DIR`s.
- `<home>/bot/auth.json` is no longer read; `check-config` names it so it can be deleted. `launchd install` no longer checks it.
- The host depends on `@earendil-works/pi-coding-agent`, pinned like the other Pi packages. Rule B7 stands: provider ids come only from `config.json`.
- Changing Pi's `models.json` needs a Pivot restart; a reload only re-checks the choices against the running registry.
