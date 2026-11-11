# Stored rows move from a package name to an entry id, once and idempotently

Status: ready-for-agent
Type: task
Blocked by: 02

Whatever derives from `{extension, instance}` in stored data is re-keyed: `TriggerDoc.source`, `Ticket.source`,
`ThreadDoc.extension` (to `entry`), cursor rows and the hashed row keys that include those strings. A stored package name
resolves to its entry: the settings key when it names one, else the single entry of that package; two entries with no
match refuses to open and asks the person.

## Note

Ticket ids and thread keys are opaque and are never recomputed; a reader that derives a row key outside `ids.ts` breaks,
so the guard is a grep in `check:deps`, not the compiler.

## Done when

A fixture home with old rows opens, a send into a migrated Thread lands in the same Thread, ticket ids are unchanged, and
a second run writes nothing.
