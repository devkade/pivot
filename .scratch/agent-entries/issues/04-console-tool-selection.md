# The page lists the agent entries and switches them, as Ultimate's Extensions panel does

Status: resolved
Type: task

## What

The owner wants the coding tools chosen from Pivot's own page, the way Ultimate's Extensions panel switches extensions on
and off (`extensions.enable` / `extensions.disable` in its settings, edited from the UI). For Pivot the source of truth is
the settings file's `extensions` entries, which already carry `enabled` and each package's own settings — the coding tools
add `tool` and `scope`.

Two person routes on the existing server (loopback and the tailnet allowlist, Origin checked as every other person route):

- `GET /api/entries` → for each entry: id, package, the attach points it provides, `enabled`, and the settings each
  package's schema declares safe to show (never a secret: the schema already refuses secret-shaped properties).
- `POST /api/entries/<id>` with `{ enabled?, settings? }` → validates against the same loader the boot uses, writes
  `config.json` atomically after copying it to the backups directory, and reports the reload the supervisor will do.

A main-scope tool the person switches on appears in Main only after the swap; the page says so rather than pretending the
change is instant.

## Open

- Whether the panel edits only `enabled`/`scope`/`tool` (a closed set per package) or any settings field. Any field is
  the honest version, but a typo becomes an outage the page caused.
- What happens when a write makes the file invalid: refuse before writing (validate first) and never leave a broken file.
- Whether Main needs a visible list of the tools it holds (the panel doubles as that list, which is Ultimate's use).

## Done when

A person switches `tool-codemode` off for Main only, the page shows the change, the supervisor swaps, and Main's tool
list no longer holds codemode while the Executor's still does. Closing that needs `scope` to be per role rather than
`both`: one entry cannot be on for one role and off for the other, so the panel must offer two switches per tool
(`main`, `executor`) and write two entries.

## Answers (2026-11-13)

- The panel edits `enabled` and `scope` only, a closed set: a slip on the page can turn an entry off or move it between
  roles, never break a setting. The owner's idea replaced the two-entries-per-tool plan: one entry keeps one switch plus a
  `both` / `main` / `executor` choice, shown when the package's settings schema has a `scope` it accepts those values for.
- A change that a boot would refuse is not written: the panel writes a candidate next to the file, runs the boot's own
  check on it (load, compose, the agent bundles), and only then copies the old file to `state/backups/` and renames the
  candidate over it. A change that asks for what is already there writes nothing.
- It applies through a new process. Which bundle an agent entry joins is fixed when the core opens, so an in-process
  extension reload would report success and change nothing. The process sends `swap-requested` and the supervisor runs
  the same overlapping swap a core change does, after the same gate (the new process loads whatever code is on disk). The
  gate or deploy's pause marker can refuse it: the file stays written and the next swap that passes applies it. Run
  without a supervisor, the panel says the change waits for the next start.
- Known: switching on a host-supplied entry writes it into the file, after the file's own entries, so its tool can move
  ahead of the other host-supplied tools in the bundle order. Harmless to behaviour; it only reorders the tool list.
- Main's visible tool list is the panel itself; nothing further was built for it.

## Done

- `packages/host/src/entries-panel.ts`, routes `GET /api/entries` and `POST /api/entries/<id>` (`request.ts`,
  `handle.ts`), wired in `main.ts`; `swap-requested` in `supervisor-protocol.ts` and `supervisor.ts`; the page's
  right-hand panel (`static/extensions.js`; the left sidebar keeps the sessions, the right panel holds settings and
  visualization, Ultimate's `panels` region).
- Tests: `entries-panel.test.ts` (list and scopes, write with backup and mode, on/off, unchanged writes nothing, refused
  changes leave the file), `server-request.test.ts` and `server-http.test.ts` (parsing, Origin, 404, 503 without a
  panel), `supervisor.test.ts` (a requested swap after the gate, only from the serving generation, refused by a failing
  gate or the pause marker),
  `agent-entries.test.ts` (scope `executor` on codemode: Main loses it, the Executor keeps it). The page was driven in a
  headless browser against a real panel over a temp file: the codemode scope and the write switch wrote the file, the
  note showed, and returning to Main brought the composer back.
