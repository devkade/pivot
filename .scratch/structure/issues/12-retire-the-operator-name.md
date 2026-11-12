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

## Note (done by 03, not this issue)

Ticket 03 already renamed the spelling this issue's "Done when" checks for: `OPERATOR_EXTENSION` is `"user"` and
`OPERATOR_HOME_THREAD` is `"user:home"` (`host/src/operator/protocol.ts`), `host/src/config.ts`'s `RESERVED_ENTRY_IDS`
reserves `"user"`, and the migration rewrites a stored `"operator"` row to `"user"` and `"operator:home"` to
`"user:home"` once, on open (`packages/core/src/migrate-identity.ts`). What is still open for this issue: the
built-in `person` entry itself (nothing composes one yet), the rest of the docs wording, and check:deps B11. The
repository-wide grep this issue's "Done when" asks for has not been run; the operator config block's own settings key
(`operator.enabled`, `operator.socketPath`, the server's own name) is a different thing and was deliberately left as
it is, not part of either rename.
