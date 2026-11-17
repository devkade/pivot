# Identity is the settings entry, and two entries of one package boot

Status: resolved
Type: task

`packages/extension-api/src/entry.ts`, `compose.ts`, `config.ts`, and the core's lookups.

## What

`EntryId` (lowercase, digits, dashes; colons refused so a Trigger ref and a URL path stay unambiguous). The Chord facet
name becomes `<package>__<entryId>`. The composer returns six tables keyed by entry (`triggers`, `channels`, `hooks`,
`executors`, `agents`, `seams`), plus `homeChannel`. The core holds only `channel(entry)` and `trigger(entry)`; it never
asks what kind an extension is. `SourceInstance` becomes `{ entry }`; the deployment instance stops being identity.
Validation at the settings loader: an id outside the charset, a reserved word, or a `provides` naming a capability the
package's `create` did not return is exit 78 naming the file. An entry may say `enabled: false` (P11): it composes nothing
and today's behaviour stands, so a feature is switched rather than deleted.

## Done when

A test boots two entries of one package, both connect, and each Trigger records its own entry. A second test turns one of
them off with `enabled: false` and shows the other still serves, with the off entry contributing nothing. Every existing
test is green, with the old names gone (no deprecated alias left behind).

## Done (this pass), narrowed

Where it lives: branch `structure-02-09` (worktree `~/.pi/agent/wt/pivot-structure-02`), not merged into the checkout the
running Pivot is served from. Merge it together with 03, never alone (see the data-safety note below).

The current architecture has no trigger/channel/hook/agent/seam capability split (04/06/08 are unbuilt) and no
`provides` (04): a package still declares one fixed kind (`messenger`, `executor`, `watchdog`) through
`PivotExtensionDefinition`. So this pass does not build six tables or a `provides` refusal; it narrows identity to the
entry id within today's three kinds, the scope issue 04 will widen once capabilities exist. Concretely:

- `EntryId` (`packages/extension-api/src/entry.ts`): branded string, `^[a-z0-9][a-z0-9-]*$`.
- The settings loader (`packages/host/src/config.ts`) refuses an id outside the charset or the reserved words
  (`builtin`, the built-in Executor's own id; `operator`, the operator socket's synthetic source) with `ConfigError`
  (exit 78), naming the file and the entry, never a value.
- `extensions.<id>.enabled: false`: `compose.ts` filters the entry out before building anything, so it composes nothing
  and a file without the key composes exactly as it does with `enabled: true` (this is about the flag only; the
  identity change below alters stored formats regardless) (two tests in `packages/host/test/compose.test.ts`).
- Chord facet name `${packageName}__${entryId}` (`compose.ts`). The design said `#`; Chord refuses `#` (and a second
  `/`) in a facet name, found by the verify-pivot run, so the separator is `__` (an entry id holds no `_`). What lets two entries of one package load into Chord at
  all, since Chord refuses a facet name twice.
- The Pivot extension table Chord composes (`PivotExtensions`, in `packages/extension-api/src/chord.ts`) is now keyed by
  entry id, not the extension's own declared `name`: `definePivotExtensionFacet` and `contributePivotExtension` take a
  required `entryId`, so no caller falls back to the name. This is what makes two entries of one package not collide
  even when the package's own `name` is fixed.
- `SourceInstance` is `{ entry: EntryId }`. Every messenger and the Watchdog carry their own `HostServices.entryId`, not
  a fixed string or the deployment's `instance`.
- Core lookups (`rt.messenger(entry)`, cursors, Thread and Source docs) all key by entry id.
- Out of scope, as the issue said: the trigger/channel split and `provides` (04), webhook/agent/judge tables (06/08),
  stored-row migration (03).

## Data-safety note for 03

Changing the id hash input means a replayed old Trigger gets a new Ticket id, and every doc field that stored
`{extension, instance}` is now `{entry}`. This must not reach a running home without 03. Every stored or derived
key/format changed:

- `packages/core/src/ids.ts`: `ticketIdOf`, `sourceKeyOf`, `triggerKeyOf` hash `[source.entry, ...]` instead of
  `[source.extension, source.instance, ...]` (ticketIdOf:7-9, sourceKeyOf:11-13, triggerKeyOf:15-17). A stored Ticket,
  Trigger or Source row keyed by the old hash is unreachable under the new one for the same logical source.
- `packages/core/src/ids.ts` `triggerRefOf`/`parseTriggerRef` (24-36): the ref string is `entry:triggerId`, not
  `extension:instance:triggerId`. A ref recorded in a conversation entry (`pivot.ticket-created`'s model content,
  `pivot.trigger`'s `data.triggerRef`, `pivot.operator-input`'s `data.triggerRef`) before this change parses as two
  fields under the old function and is no longer parseable by `parseTriggerRef` at all (it now splits at the first
  colon only).
- `packages/core/src/docs.ts`: `TriggerState.source` (`{extension, instance}` to `{entry}`, docs.ts:16), `ThreadState`'s
  identity field (`extension` to `entry`, docs.ts:61), `SourceState` (`{extension, instance}` to `{entry}`, docs.ts:111-112).
  These are `pivot.trigger`, `pivot.thread` and `pivot.source` document families; an old row read with the new field
  names shows an empty/undefined identity instead of a stored value (no migration has run yet).
- `packages/core/src/ticket-types.ts`: `TicketInput.source` and `TicketInput.resume.source` (`{extension, instance}` to
  `{entry}`, ticket-types.ts:5 and 25). Stored inside every `pivot.ticket` task's input.
- Model-facing text: the triggerRef shown to Main in `relayText`/`deliveryText`/`handoverNoticeText`
  (`packages/core/src/messages.ts`) changed shape from `extension:instance:triggerId` to `entry:triggerId`; five pins in
  `packages/core/test/prompt-files.test.ts` (`handoverNotice`, `resumeCompleted`, `resumeDropped`, `resumeFaulted`,
  `answerText`) moved with it in this same commit, each with the before/after noted inline. The tool parameter
  descriptions in `packages/core/src/tools.ts` (`create_ticket`/`deliver`'s `triggerRef` field) were reworded to
  `entry:triggerId` too; their hash-pinned top-level descriptions (`readPrompt("tools/*.md")`) are untouched.
- `extensions/messenger/src/index.ts`: `DiscordMessengerConfig.instance` renamed to `entry`; a running Discord
  messenger's Triggers carry the entry id, not the old `instance` setting.
- `extensions/watchdog/src/config.ts`: `WatchdogConfig.instance` renamed to `entry`, same reason.

Undecided, and 03's to decide: how existing rows (`pivot.trigger`, `pivot.thread`, `pivot.source`, `pivot.ticket`) are
rewritten. One candidate is a field rename with the entry derived from the old `extension` and `instance` dropped; it
collides only for a home that ran two `instance` values under one `extension`, which nothing produces today.

## Verified

`npm run check:dev` (917 fast tests, 916 pass, 1 pre-existing skip; all 134 e2e pass). `verify-pivot` run
`20261112-121541` (`~/.pivot-dev/verify/20261112-121541/evidence/`): one ack, one result, `work/0c16a4c7deb4dff9/hello.txt` holds `hi`, and
`pivot.receive` records `entry: "discord"`. The first launch of that run is what found Chord refusing `#`; the
compose test now loads the composed facets into a real Chord host so the unit suite catches it.
