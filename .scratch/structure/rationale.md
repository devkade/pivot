# Structure: surfaces, executors and the server

Status: needs-triage (architect Phase C: the owner approved the structure on 2026-11-12; the unit of an agent function
is open in `issues/13`, and the four questions of `issues/01` stand)

Sketch: `sketch.ts` beside this file; it type-checks against the checkout (`npx tsc -p .scratch/structure/tsconfig.json`).
Base: candidate 2 (per-attach-point capabilities bound by an entry's `provides`), with grafts from candidates 1 and 3.
Grounding: `/tmp/architect-structure/` (kept outside the repo).

## Problem

Pivot's contracts grew one part at a time: a messenger fusing inbound and outbound, an Executor with two shapes forked by
an optional field, a Watchdog outside every table, and a read surface with no representation in the extension API. The
owner wants one shape: a small core, everything else attached through a few contracts, both Executor structures open
(a pi-durable conversation, and panes in herdr/rex/tmux). Three constraints make it non-obvious. Identity is a key in
twelve places, and two entries of one package fail at three independent layers today (Chord refuses the facet name,
`keyedEntries` drops the second, `SourceInstance` and `ThreadDoc.extension` collide), so fixing it is a table change plus
a stored-row migration. Only the host may open `pivot.sqlite`, so an overlapping swap must bind without storage. And no
surface or executor may add a period step that `verification/ticket-periods` does not have.

## Usage (caller's view)

`sketch.ts` opens with a README and three call sites: a Discord package returning `trigger` and `channel` for one entry; a
GitHub package returning a `webhook` route whose 2xx cannot be written without a verified sender, and whose Trigger answers
in a Thread a *different* entry owns; and a multiplexer Executor over panes with a claim file. The settings file in the
same block runs two entries of the Discord package side by side.

## Shape

**Identity is the entry.** `EntryId` is a branded, colon-free, lowercase string, so a Trigger ref, a health key and a URL
path all carry it without escaping; `SourceInstance` becomes `{ entry }` and the deployment `instance` stops being
identity. The composer returns six tables keyed by `EntryId`; the core holds only `channel(entry)` and `trigger(entry)`;
the Chord facet name becomes `<package>__<entryId>`, which is the one line that lets two entries of one package boot at
all. Stored rows are re-keyed while the host is stopped, in one idempotent transaction with a version row.

**A Thread's consumer and its answerer are separate facts.** `ThreadDoc.entry` records which entry took the Trigger;
`ThreadDoc.channel?` records which entry may send into that Thread, and `undefined` means the run's own text is the
answer. This is what makes the owner's central case structural instead of incidental: a GitHub event can open a Ticket
whose result is answered in Discord. Nothing else in the three candidates carries that fact.

**Attach points, not one fat object.** `ATTACH_POINTS = ["trigger", "channel", "webhook", "executor", "agent"]`; a package
declares one settings schema and may return several, and the settings file binds them per entry with `provides`. The core
never asks "is this a messenger"; it asks the table for the entry's channel. A webhook route carries `trust: "door" | "public"`,
and a `public` reply is `{ status: 2xx, verified: VerifiedSender }` where `VerifiedSender` can only be minted by
`verifyHmac` over the raw bytes: a 2xx cannot be written without a sender check (per encode-lessons-in-structure).

**The server keeps the one-server shape and gains the overlap swap.** Byte-blind proxy, hold queue, three constant 503s,
static files that `classifyChange` ignores. `prepared` loads config, composes, mounts webhooks and binds the port with no
database; `go` is the only `openStorage`; `release` lets the old generation answer `unavailable` while it drains;
`reacquire` takes the port back if the new generation fails after release. `Request` gets two Records over its kinds:
`WRITES` (an Origin is required) and `AUTH` (`person` or `push`), and a `funnel` door admits `push` only.

**The executor contract absorbs the four properties Phase A found missing.** `workDir` in `ExecutorContext` for every
Executor, named only through `TicketPath`; `Evidence` required where a Report enters; `lastProgressAt` moved by accepted
progress reports, never derived from the last Report's time; `maxSessions` as a count whose refusal is a `failed` Report.
`claim.json` is the only durable memory an external Executor gets, and `reconcile` is what makes "the pane is gone" true
when a killed generation never ran `stop`. The pane driver needs no core change.

**Agent functions are entries**, carrying tools, prompt sections and subagent declarations; the period tools stay in
reserved core bundles, so a Pivot with no `agent` entry behaves as today. **The three judgement seams are types with no
caller**: intake between `receive` and Main, completion answering on a stored `Binding` (it ends nothing), stall between
`detect.ts` and the stop or retry the core already has.

## Synthesis decision

Three candidates, each told a different unit for the surface contract and a different way for an extension to obtain a
request path. The recorded facts that decided it:

| Candidate | Unit | Push path | Fate |
|---|---|---|---|
| 2 (base) | one kind per attach point, bound by an entry's `provides` | `/webhooks/<entryId><path>`, `trust` per route | **base** |
| 1 | one `trigger` object with optional `channel?`/`webhook?` | server-owned slot, extension authenticates | grafted: bounds as a size and a count; one decider per seam slot, refused at load |
| 3 | declaration plus drivers (`defineSurface({attach, transports})`) | `served` trees the surface owns, exhaustive `AUTH` table | grafted: `AUTH` as a Record over request kinds; `EntryId` charset and reserved words refused at load |

Base wins on two grounds. It is the only one where a Thread's answerer is not the Trigger's source, which is the owner's
stated case (a GitHub source with a Discord answer) and today's `reply`'s blind spot. And it keeps the core to two lookups
(`channel(entry)`, `trigger(entry)`) with the tables built by the composer, so the core still branches on presence, never
on a name. Candidate 1's optional-capability object is smaller, but it leaves the contract suite and its fake fused and
makes a webhook-only surface carry members it cannot honour. Candidate 3 is deeper, yet it pays for a `served` transport
and a `read` attach point that nothing fills today: the same speculative slot candidate 1 argues against, and the arena
rubric's red flag.

Both losers were read end to end. Their trade-off sections were accurate, and each named the shape that beat it.

The cross-judge seat was skipped, which the arena rules allow only when no eligible model can run: opus is the parent's
family and was rate-limited, glm authored candidates 1 and 3, deepseek authored the base. A judge drawn from those three
would have scored its own work, so the pick above is mine alone, with the rubric and the two losing candidates' own
arguments as the check.

## Tradeoffs accepted

- We accept a `provides` list a person can get wrong (refused at load, naming the file), for one token per connection.
- We accept a second identity field and a migration that runs while Pivot is stopped, for an answer route that is not the
  trigger's own name.
- We accept one more swap message (`apply`/`applied`), so a change is never re-applied after a crash.
- We accept a work directory for external Executors too, so one rule covers both and a refusal can name the file.
- We accept that a claim file lives outside the database and is editable by anyone with shell access, in exchange for one
  writer and no extension-writable document slot.
- We accept that a Funnel door refuses every person route, so a person reaching Pivot remotely uses the tailnet.

## Alternatives considered

- **One `surface` kind with optional capabilities** (candidate 1): one table, one object, but the kind still answers "is
  this a messenger?" at every call site, and a Thread's answerer stays the Trigger's source.
- **Declaration plus drivers** (candidate 3): the best types of the three (`AUTH` exhaustive, branded ids, derived mount
  table), but it buys a `served` transport and a `read` attach point for fillers that do not exist.
- **A surface described by data**: one interpreting adapter where every platform's quirks land, so each new quirk changes
  the core.
- **No `read` capability**: reads are pull and the core never calls out, so a `read` attach point has no caller (the
  mistake `threadContext` already is). Who owns the read surface stays open.

## Open questions and risks

- Who owns the read surface: one `readOf` in the host, or an attach point once a reader is not an HTTP client?
- Does `retry_ticket` stay? `StallJudge` can ask for a retry without a tool existing.
- The four questions of `.scratch/one-server/rationale.md` stand: the stored `"operator"` id, the SIGKILL-survival proof,
  the `server.enabled: false` answer, automatic rollback.
- Risk: over `maxSessions` the start phase waits a tick; whether that is liveness-safe is a question for
  `verification/ticket-periods`.
- Risk: `emit` plus `receive` gives a webhook the listener's dedupe path, so a replay with a new id yields two Triggers. That
  is a rule for surface authors, not a check.
- Risk: a stored `Binding` must never let resolver code call a period step; B13 covers tools, not seams.
- Risk: the migration rewrites hashed row keys, so a reader deriving them outside `ids.ts` breaks; the guard is grep, not
  the compiler.

## The plan in this repo's tracker

The move order above is filed as `.scratch/structure/issues/01` to `12`, so `npm run issues` and `npm run issues:frontier`
show what can start. 01 is the owner's four decisions; 02 unblocks the four parallel tracks (03 migration, 04 the
capability split, 06 the server, 07 the executor contract); 10 and 11 close them out; 12 retires the name.

## Next implementation step

Introduce `EntryId` and the per-entry tables in `packages/extension-api` and `compose.ts`, with the facet name carrying the
entry id, proven by a test that boots two entries of one package and connects both.

## Move order

1. **EntryId.** `entry.ts`, config validation (charset, reserved words, exit 78), facet name `<package>__<entryId>`, the six
   tables, `channel(entry)`/`trigger(entry)`. Verify: existing tests green; two entries of one package both boot and
   connect.
2. **Stored identity migration.** `migrate` re-keys whatever derives from `{extension, instance}` in one idempotent
   transaction behind a version row. Verify: a fixture with old rows; a send into a migrated Thread; ticket ids and thread
   keys untouched.
3. **Capability split.** `trigger`/`channel` contract types and suites (the 452-line messenger contract splits ~190/112),
   the Discord package returns both, `rt.messenger` gone, the core asks for a channel. Verify: both suites green; one way
   to reach a channel.
4. **Thread's answerer.** `ThreadDoc.channel`, `homeChannel`, delivery through the entry that owns the answer, and the
   cross-surface case (GitHub Trigger, Discord answer) as a test. Verify: a Ticket opened by one entry answered in
   another's thread; the period model untouched.
5. **Server, webhooks and auth in one pass.** `server/{request,admit,webhooks,handle,stream,assets}`, the `WRITES`/`AUTH`
   Records, `Door` with `funnel`, `WEBHOOK_BODY_BYTES`/`WEBHOOK_MAX_HEADERS`. Verify: admission-table unit tests; an e2e signed
   webhook to a Trigger; a Funnel door refusing a person route.
6. **Executor contract.** `workDir`/`TicketPath`, `Evidence`, `lastProgressAt`, `maxSessions`, `claim.json`, `reconcile`;
   contract cases. Verify: executor-contract green; a pane-driver fake proving re-attach, busy-safe delivery and a proven
   dead pane.
7. **Agent entries and the reserved bundles.** Verify: off state byte for byte, with a test.
8. **Seams as types.** No caller; one test asserts nothing core calls them. Verify: `tsc`, ticket-periods green.
9. **P9 overlap swap.** `prepared`/`apply`/`hold`/`release`/`go`/`ready`/`reacquire`, the hold queue, three 503s. Verify:
   supervisor tests with fakes; an e2e swapping under load with no dropped request and no double open; `verify-pivot`.
10. **Delete the socket and the console package**; B3', B11, B12, B13, B14; docs. Verify: `check:deps`, the operator e2e
    suites against HTTP, `verify-environments`.

## Carry-over

The 39 rows of candidate 2's table are kept; the seeded 23 from `grounding/how-server.md` all appear there with their
fate. Changes this synthesis makes to that table:

| Row | Change |
|---|---|
| 9 (auth matrix) | extended: `AUTH` is exhaustive over request kinds, and `funnel` refuses person routes (graft, candidate 3) |
| 13 (bounds) | plus `WEBHOOK_BODY_BYTES` and `WEBHOOK_MAX_HEADERS`, a size and a count (graft, candidate 1) |
| 37 (seams) | plus: one decider per slot, a second provider refused at load (graft, candidate 1) |
| 24 (identity) | `EntryId` charset and reserved words validated at load with exit 78 (graft, candidate 3) |

Everything else is unchanged from the base, including its named gaps: the read surface's owner, `retry_ticket`, and the
four questions carried from `.scratch/one-server/rationale.md`.
