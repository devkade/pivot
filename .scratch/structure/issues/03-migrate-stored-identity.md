# Stored rows move from a package name to an entry id, once and idempotently

Status: resolved
Type: task
Blocked by: 02

Whatever derives from `{extension, instance}` in stored data is re-keyed: `TriggerDoc.source`, `Ticket.source`,
`ThreadDoc.extension` (to `entry`), cursor rows and the hashed row keys that include those strings. A stored package name
resolves to its entry: the settings key when it names one, else the single entry of that package; two entries with no
match refuses to open and asks the person.

The same pass rewrites the stored `"operator"` id to `"user"` and the home thread `operator:home` to `user:home`
(01, answer 3). No alias read is left behind; ticket 12 relies on it.

## Note

Ticket ids and thread keys are opaque and are never recomputed; a reader that derives a row key outside `ids.ts` breaks,
so the guard is a grep in `check:deps`, not the compiler.

## Done when

A fixture home with old rows opens, a send into a migrated Thread lands in the same Thread, ticket ids are unchanged, an
`"operator"`-sourced row reads back as `"user"` and still authorizes `say`, and a second run writes nothing.

## Done

Built on branch `structure-02-09` (worktree `~/.pi/agent/wt/pivot-structure-02`).

**Where it runs.** `packages/core/src/migrate-identity.ts`, called once at the top of `createPivotCore(...).open()`
(`runtime.ts`), directly against the raw `Storage` the Harness has not wrapped yet, before `Harness.open` even reads the
registry. This is the only point the core holds `Storage` itself: `Tx`'s typed `doc()`/`retireDoc()` can read or write
one family member by its key, but nothing enumerates every member of a family, so a stored row's hashed address could
not otherwise be found to move.

**What it migrates.** Content-detected, not version-gated (02 renamed fields without bumping a doc version): a
`pivot.trigger`/`pivot.thread`/`pivot.source` row whose stored value still carries `extension`/`instance` is rewritten
to `{entry}` and, for `TriggerDoc` and `SourceDoc` (whose family key hashes the identity), moved to the new hashed
address (`document.create` of the new incarnation plus `document.retire` of the old, in the same commit).
`ThreadDoc`'s key hashes the threadKey string, not the identity, so it is rewritten in place (`document.change`)
unless the threadKey text itself changed (the operator's own home thread, see below), in which case it moves too. A
`pivot.ticket` task's `input.source`/`input.resume.source` are rewritten the same way; `input.ticketId` and every
task's own id are never touched (ids.ts never recomputes them, so a replayed old Trigger must still dedupe against
the same Ticket). The stored `"operator"` source id becomes `"user"` unconditionally (01, answer 3; it was never a
settings entry, so it is never in the host's resolved map), and the literal thread key `"operator:home"` becomes
`"user:home"` wherever it appears in a migrated row (ThreadDoc's own key and content, TriggerDoc's `threadKeys`/
`references`, SourceDoc's `threads` dictionary keys, a ticket's `startThread`/`resume.threadKey`). `pivot.receipt`,
`pivot.outbox` and `pivot.ticket-threads` are untouched: a Receipt is only ever created for a thread with a messenger
(`reply.ts`'s own guard), and the operator has none, so no Receipt or ticket-threads row can name its home thread.

**Identity resolution.** A stored package name resolves to the entry id it is now: the settings entry whose id
already equals it, else the single currently-configured messenger whose own declared name equals it (`compose.ts`'s
`identityMapOf`, every entry self-mapped regardless of `enabled`). Two or more messengers declaring the same name
with neither named for it is not rejected at compose time (a real two-entries-of-one-package deployment always
shares its package's fixed `name`, so refusing it there would break 02's own feature for every multi-entry
deployment that has not yet migrated anything); it is recorded as `{ambiguous: [...]}` in the resolved map
(`IdentityResolution`, `@pivot/core`) and only refuses the open if a stored row actually names it
(`IdentityMigrationError`, naming the candidates). A name the map does not know at all (no entry, no ambiguity)
also refuses, naming the orphaned package. The host passes the resolved map as plain values
(`HostConfig.migrateIdentity` -> `PivotCoreOptions.migrateIdentity`); the core does no settings I/O.

**Idempotence and crash safety.** Every write the migration makes for one open is gathered into writes and sent as
one `storage.commit([writes], ...)` call: one atomic batch, so a crash mid-migration leaves either everything applied
or nothing, and the next open starts the scan over from the same, still-old, stored shape. A clean run that finds
nothing old-shaped gathers zero writes and calls `commit` not at all (content detection, not a marker, per the
Done-when's literal "a second run writes nothing"; a marker doc would itself be a write on the very first clean open,
which the fixture test catches).

**Old triggerRefs inside conversation history.** Investigated rewriting the stored Durable entries that hold a
pre-migration `extension:instance:triggerId` ref (`pivot.ticket-created`, `pivot.trigger`, `pivot.operator-input`):
Durable's entries are the model's own replayed conversation history, immutable by the engine's own design (append-
only; nothing in the public `Storage`/`Session` surface lets an existing entry's content change, only new ones
append), and rewriting them would make a compaction summary or the model's own earlier quote of that text disagree
with what is now stored. Decided not to rewrite them. Instead `ids.ts`'s `parseTriggerRef` takes an optional
`resolveLegacy` callback: it tries the current one-colon form first, and only reads the legacy three-part form
(dropping `instance`) when the first part resolves through the same map `migrate-identity.ts` uses. `tools.ts`'s
`create_ticket`/`deliver` pass `rt.options.migrateIdentity` through it, so a model that still quotes an old ref from
before this shipped is read correctly rather than silently mis-parsed as a one-colon ref with a garbled triggerId.
Known, accepted edge: if a *new*-format triggerId itself contains a colon and its entry happens to collide with a
recognized legacy name, the heuristic can misread it as the legacy form; real triggerIds (messenger message ids) do
not do this today.

**Tests.** `packages/core/test/migrate-identity.test.ts`: "a home from before 02 migrates its stored identity once,
on open, and a second open writes nothing" (an end-to-end fixture: a Ticket and an operator-sourced Ticket built on
today's code, downgraded at the storage layer into the exact pre-02 shape mirroring `migrate-identity.ts` in reverse,
reopened over the same SQLite file; checks the Ticket id is unchanged, the operator row reads back `"user"`, a send
into the migrated Thread shows the existing Ticket as a candidate, the renamed home Thread is reachable, and a
replayed old Trigger dedupes), plus "a stored row naming an extension two entries share ... refuses to open" and
"... no configured entry knows refuses to open" (both call `migrateIdentity` directly against a minimal fixture).
`packages/host/test/compose.test.ts` gained the identity-map tests: the two-entries-of-one-package test now also
asserts it composes to `{ambiguous: [...]}` rather than throwing, plus three new tests for the resolution rules
themselves (exact match, single-messenger match, a disabled entry still resolving by its own id).

**Also done in this pass (touches issue 12).** The synthetic source the operator socket emits, and its home thread,
are renamed at the source: `OPERATOR_EXTENSION` is now `"user"` and `OPERATOR_HOME_THREAD` is `"user:home"`
(`host/src/operator/protocol.ts`), and `host/src/config.ts`'s `RESERVED_ENTRY_IDS` reserves `"user"` in place of
`"operator"`. One spelling, stored and new. Noted in issue 12's file; its own scope (the `person` entry, docs,
check:deps B11) is untouched.

**Verified.** `npm run check:fast` (923 tests, 922 pass, 1 pre-existing skip) and `npm run test:e2e:affected`
(134/134; the change touched files with no e2e rule, so every suite ran). `verification/ticket-periods/sync-check.sh`
exits reporting `runtime.ts`, `deliver.ts`, `recovery.ts` and `report.ts` changed since the sync commit (the latter
three already changed by 02, before this pass) but all 14 guard patterns the TLA+ model relies on still match
verbatim; `runtime.ts`'s only change is the one `migrateIdentity` call, added before `Harness.open` and outside the
lock, stop, deliver, report and recovery machinery entirely, so the Ticket period model needs no update.

**Correction, against a read-only snapshot of the live database (`/tmp/prod-snap/pivot.sqlite`).** The pass above
assumed the old shape is `{extension, instance}`. Measured on the snapshot (`documents`/`document_revisions`, `tasks`),
every stored row is the older `{plugin, instance}` shape: `049067c` renamed the code's field names (`plugin` ->
`extension`) but never migrated stored rows, and the live Pivot still runs pre-rename code. Running the migration
above against the snapshot made 0 commits; it never matched `plugin`.

`legacyNameOf` in `migrate-identity.ts` now reads one container and checks `plugin` first, then `extension`: one
reader for both shapes, not two copies of the resolve-and-rewrite logic. Applied everywhere a legacy name can appear:
`TriggerDoc.source` (`{plugin, instance}` or `{extension, instance}`), `ThreadDoc`'s bare top-level field (the live
rows hold bare `plugin` with no `instance` at all; a `{extension, instance}` dev home is read the same way),
`SourceDoc`'s bare top-level field, and a `pivot.ticket` task's `input.source`/`input.resume.source`. `instance` is
now always stripped from the rewritten value regardless of which legacy field carried it.

Per-family verdict, re-checked against real snapshot rows (not reasoning alone): `pivot.trigger` (65 rows),
`pivot.source` (3: `discord`, `watchdog`, `operator`), `pivot.thread` (6) all carry the legacy shape and are migrated.
`pivot.ticket` tasks (19) carry `input.source.plugin` and are migrated; ticket ids are untouched. `pivot.receipt` (86),
`pivot.outbox` (1) and `pivot.ticket-threads` (8) hold no `plugin`/`extension` field in any real row (their
`threadKey` strings are already single-colon, e.g. `discord:1567251965082210424`, never the three-part legacy form);
`pivot.ticket-assignments` (4) holds only `{latest}`. All four need no migration, confirmed by direct row inspection
rather than the prior pass's unverified reasoning.

`parseTriggerRef`'s legacy resolver already matched the real `discord:pivot:<triggerId>` shape in conversation
history (it drops the middle `instance` segment unconditionally); a new test pins this against the real format.

**Real-data check** (copy of the snapshot, `migrateIdentity` run with `{discord: "discord", watchdog: "watchdog"}`):
round 1 (first run against the still-legacy copy) committed once; round 2 (same storage, reopened) committed zero
times. After both runs, 0 rows across `pivot.trigger`/`pivot.thread`/`pivot.source`/`pivot.ticket` still contain a
`plugin` or `extension` field. All 19 `pivot.ticket` task ids are unchanged before and after. For 3 real old
triggerIds pulled from the snapshot, `triggerKeyOf({entry: "discord"}, triggerId)` found the migrated `pivot.trigger`
document for all three, so a replayed Discord message dedupes instead of minting a second Ticket.

Fixture coverage added: `migrate-identity.test.ts` gained a direct-document test for the `{plugin, instance}`/bare
`plugin` shapes (mirroring the real row shapes above) alongside the existing `{extension, instance}` fixture, and a
`parseTriggerRef` test against the real `discord:pivot:<id>` and `operator:pivot:<id>` forms.

Re-verified: `npm run check:dev` (`check:fast` 924/925, 1 pre-existing skip; `test:e2e:affected` ran every suite,
134/134, same as before, since this pass touched only the same files with no e2e rule).

## Verified (author session)

On a fresh copy of the live database snapshot: round 1 one commit, round 2 none; 19 `pivot.ticket` task ids unchanged;
0 live revisions or tasks still holding `plugin`/`extension`; `pragma integrity_check` ok; the new `status` command reads
the migrated copy (8 completed Tickets). `verify-pivot` run `20261112-130715`: one ack, one result, `source=discord`. The
same run showed the Executor writing `hello.txt` into `agent/tickets/` rather than its own Ticket directory: P7, issue
07's, not this one's.
