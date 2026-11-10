# Secrets live in Pivot's own auth.json, and Executor shells get a filtered environment

> **Superseded in part by [ADR 0016](0016-model-logins-and-providers-are-shared-with-pi.md):** model-provider credentials are Pi's own (`~/.pi/agent/auth.json`); Pivot has no `auth.json`. The filtered Executor environment stands.

> **Superseded in part by [ADR 0010](0010-messenger-secrets-stay-in-the-messenger-tool-and-auth-json-holds-provider-keys.md).** The first half below (where the secrets live) no longer holds: messenger tokens stay in agent-messenger's store, and `auth.json` holds only model-provider keys. The filtered Executor environment (second half) stands.

~~Model keys and messenger tokens live in `~/.pivot/bot/auth.json` (mode 0600), in the same format as Pi's `auth.json`, read through pi-ai's `CredentialStore` and by the messenger plugin; they are never put in the process environment.~~ Model-provider keys live in `~/.pivot/bot/auth.json` (mode 0600), in the same format as Pi's `auth.json`, read through pi-ai's `CredentialStore`; no secret is put in the process environment. Durable's bash tool passes the whole process environment to child shells by default, so the Executor plugin sets `inheritEnv = false` and passes only an allowlist (PATH, HOME, LANG, TMPDIR, and keys the Ticket needs).

## Considered Options

- **Environment variables**: simplest, but every Executor shell could read them with `env`.
- **Sharing Pi's `~/.pi/agent/auth.json`**: no second login, but logging out of Pi would stop Pivot.
- **macOS Keychain via `!security find-generic-password`**: keeps secrets off disk; the file format allows moving there later.

## Consequences

- Accepted risk: an Executor shell runs as the same OS user and can still read the file directly, the same exposure Pi's own bash tool has. Closing it needs a separate OS user or a container for Executor tools, a later option.
- Executor work lives under `~/.pivot/agent/`, apart from Pivot's own state in `~/.pivot/bot/`.
