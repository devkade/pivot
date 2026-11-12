# Identity is the settings entry, and two entries of one package boot

Status: ready-for-agent
Type: task

`packages/extension-api/src/entry.ts`, `compose.ts`, `config.ts`, and the core's lookups.

## What

`EntryId` (lowercase, digits, dashes; colons refused so a Trigger ref and a URL path stay unambiguous). The Chord facet
name becomes `<package>#<entryId>`. The composer returns six tables keyed by entry (`triggers`, `channels`, `hooks`,
`executors`, `agents`, `seams`), plus `homeChannel`. The core holds only `channel(entry)` and `trigger(entry)`; it never
asks what kind an extension is. `SourceInstance` becomes `{ entry }`; the deployment instance stops being identity.
Validation at the settings loader: an id outside the charset, a reserved word, or a `provides` naming a capability the
package's `create` did not return is exit 78 naming the file. An entry may say `enabled: false` (P11): it composes nothing
and today's behaviour stands, so a feature is switched rather than deleted.

## Done when

A test boots two entries of one package, both connect, and each Trigger records its own entry. A second test turns one of
them off with `enabled: false` and shows the other still serves, with the off entry contributing nothing. Every existing
test is green, with the old names gone (no deprecated alias left behind).
