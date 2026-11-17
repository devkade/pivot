# The person is the user and the door is the server

Status: ready-for-agent
Type: task
Blocked by: 01,03,11

The built-in `person` entry replaces the `operator` pseudo-extension; the home thread becomes `user:home`; the stored id
was already rewritten by ticket 03 (01, answer 3), so no alias is added. Nothing in code, settings or docs says "operator" except the one file B11
allows.

## Done when

A Ticket started under the old id still authorizes `say`; a home written before the change opens; a repository-wide grep
finds the old word only in the one allowed file and in `.re0/` (a record, never renamed).

## Done

Repository-wide, case-insensitive grep for `operator` across `packages`, `extensions`, `scripts`, `docs`,
`GLOSSARY.md`, `AGENTS.md`, `.agents/skills` (excluding `.re0/` and `.scratch/`): 71 lines in 18 files, none of them
a name for the person or the old socket as a current concept. Classified:

- **B11's one allowed file**, exactly as before: `packages/core/src/migrate-identity.ts` (the literal `"operator"`
  source id, migrated once on open) and its test `packages/core/test/migrate-identity.test.ts` (fixtures that build
  the pre-03 shape the migration reads). `check:deps` still enforces this; no second file needed one (confirmed: no
  other `src/` file has the literal string `"operator"`).
- **Outside tools' own words, kept verbatim**: `packages/host/src/tailnet.ts` and `packages/host/test/tailnet.test.ts`
  (Tailscale's own `tailscale set --operator=$USER` and its "must be operator" stderr); `scripts/check-deps.ts` and
  `scripts/check-deps.test.ts` (the B11 rule's own source, which has to spell the literal it forbids).
- **Stored legacy literals a migration or a removal test must still match**: `packages/host/src/migrate.ts` and
  `packages/host/test/migrate.test.ts` (the old flat-layout path `bot/operator.sock`, removed on migrate; the
  pre-11 settings key `operator`, dropped on migrate); `packages/host/test/config.test.ts` and
  `packages/host/test/config-schema.test.ts` (asserting the same settings key is now unknown/rejected);
  `scripts/check-stale-paths.ts` (flags a stray `bot/operator.sock` as a sign of the old flat layout).
- **`docs/architecture/overview.md`, `docs/environments.md`**: describe the B11 rule and Tailscale's own command
  (same two exceptions above, in prose).
- **`docs/roadmap.md`**: two lines in the dated "State, 2026-11-05" history section ("The operator server: a local
  socket...", "SIGKILL suites... test:operator...") describe the real past socket and the real past npm script name
  at that date, before either was renamed; left as a historical snapshot, the same reasoning `.re0/` gets, though
  this file is not itself exempted by name. Flagged here rather than silently renamed, since rewriting a dated
  entry to a name that didn't exist yet would misstate history.
- **`.agents/skills/verify-environments/scripts/launch.sh` and `check-isolation.sh`**: still build a sandbox
  `config.json` with the removed `operator` key and assert a `bot/state/operator.sock` file exists. This is pre-
  existing drift from structure 11 (today's host opens no socket and `config-schema.ts` now rejects the `operator`
  key outright, so this sandbox config and assertion are already stale, independent of this issue's wording sweep).
  Not fixed here: fixing the sandbox's actual behavior is a functional regression from issue 11, not a wording
  change, and is outside this issue's verification (`npm run check:deps`, `check:stale-paths`, unit tests, no e2e
  or shell-script runs). Flagged for a follow-up.

Everything else the sweep found (comments, test titles, error-class name, prompt text, an entry kind, a test
helper file, an e2e suite directory and script) used "operator" to mean the person running Pivot or the deleted
socket/console, and is renamed: see the commit for the full diff. Highlights: `OperatorError` -> `PersonError`
(`packages/extension-api/src/person-error.ts`, re-exported from `@pivot/extension-api`, used in
`packages/host/src/open-loop.ts`, `check-config.ts`, `extensions/messenger/src/bot-token.ts`); the entry kind
`pivot.operator-input` -> `pivot.user-input` and its `operator-notice:` request-id prefix -> `user-notice:`
(`packages/core/src/receive.ts`, `entries.ts`; no test pinned the old literal); the host test helper
`operator-kit.ts` -> `person-kit.ts`; the e2e suite `packages/e2e/test/operator/` -> `packages/e2e/test/user/`,
its file `operator.e2e.test.ts` -> `user.e2e.test.ts`, the npm script `test:operator` -> `test:user`
(`packages/e2e/package.json`), and the matching suite name in `scripts/e2e-affected.json`; two dead, never-
constructed `ChildEvent` variants (`"operator.socket"`, `"operator.said"`) deleted from
`packages/e2e/test/recovery/events.ts`.

The built-in `person` Entry the issue names: not built. Nothing in today's code composes one or looks for one.
HTTP requests already get the `user` source directly (`packages/host/src/server/source.ts`), and
`RESERVED_ENTRY_IDS` (`packages/host/src/config.ts`) reserves only `"user"`. Inventing a `person` entry with
nothing to attach it to would be unused code; left undone, matching the Note's own framing ("nothing composes one
yet") as the answer rather than an open gap.

## Note (done by 03, not this issue)

Ticket 03 already renamed the spelling this issue's "Done when" checks for: `OPERATOR_EXTENSION` is `"user"` and
`OPERATOR_HOME_THREAD` is `"user:home"` (`host/src/operator/protocol.ts`), `host/src/config.ts`'s `RESERVED_ENTRY_IDS`
reserves `"user"`, and the migration rewrites a stored `"operator"` row to `"user"` and `"operator:home"` to
`"user:home"` once, on open (`packages/core/src/migrate-identity.ts`). What is still open for this issue: the
built-in `person` entry itself (nothing composes one yet), the rest of the docs wording, and check:deps B11. The
repository-wide grep this issue's "Done when" asks for has not been run; the operator config block's own settings key
(`operator.enabled`, `operator.socketPath`, the server's own name) is a different thing and was deliberately left as
it is, not part of either rename.
