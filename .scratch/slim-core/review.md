# Slim core: the inbound/outbound and builtin-extension review

Goal: Pivot's core carries only the Ticket domain and the two seams; every capability beside them lives in an in-repo
extension, tagged as builtin the way `HazAT/ultimate` tags its core tier. Set by the operator on 2026-11-11 in the request
that opened this branch (`refactor/slim-core-tools`), and confirmed once, there. A different goal waits at the stop as a
proposal; the run judges against the stated one.

Scope: what the core and the host hold that is not the Ticket domain (inbound seam, outbound seam, the web operator,
the built-in Executor, skills/images/codemode, compaction, retry, the operator CLIs, the supervisor, the two extension
packages) plus the extension tag itself. It does not re-question what `review.md` in `.scratch/core-tools/` settled on
2026-11-11 except where this request changes the answer, and those rows cite that run.

What the survey found, in one line each:

- Inbound is already one funnel: every input becomes a `Trigger` and enters through `receive` (`packages/core/src/receive.ts`).
  Three sources today — the Discord messenger, the timer Watchdog extension, and the web operator.
- Outbound is only half one funnel: `reply` writes a Receipt, the Outbox sweeper sends it through the Thread's messenger
  extension. The web operator is not a messenger, so `reply` throws `no_messenger` there, `answerLine` tells Main to answer
  in plain text, and the console gets that text by tailing Durable entries (`chat.follow`). Two mechanisms, one of them
  outside the seam.
- "Builtin" is expressed geographically today, not by a tag: `builtin-executor.ts`, `builtin-env.ts`,
  `builtin-self-check.ts` inside core; the operator socket and the console in the host; the two extension packages outside.
  The extension table has `kind` and nothing else.

## The table

| Item | Serves | Source | Holds | Bought | Orphans | Re-add | Verdict | Reason |
|---|---|---|---|---|---|---|---|---|
| Inbound seam: `receive` + `SourceExtension` + `Trigger` | Goal's first half: every input lands in one inbox | operator, e5b4059 (S1a, 2026-11-04) | yes | Discord, the web operator and the Watchdog all call one function; duplicate suppression per `triggerId`, `disposition`, source cursors | `TriggerDoc`, `candidates.ts` (132), `source-cursors.ts` (56), all three sources | high | keep | The inbox the request asks for already exists and nothing about this request changes it |
| Outbound seam: `reply` → Receipt → Outbox → `messenger.send` | Goal's second half: a result goes back where it came from | operator, e5b4059 (S1a, 2026-11-04) | yes | Thread-to-extension routing, attempt counting before each send, idempotent `messageId`, a sweeper that retries | `ReceiptDoc`, `OutboxDoc`, the sweeper, every messenger's `send` | high | keep | The sink registry the request describes is Thread → extension. This row needs nothing; the row below is what breaks it |
| Web operator's outbound bypass: `chat.say` → `receive`, answer only through `chat.follow` entry tail | Goal's second half (serves it today only by accident) | operator, 05c1f8b (2026-11-05), 74b600f (2026-11-10) | yes | The console shows the conversation live, with no messenger to send through | console hub subscription, `chat.follow`, `main-answer.ts`'s "their text stays in Main's conversation" | low: one service re-registered | simplify | `operator` is not a registered messenger, so `reply` throws `no_messenger` and `answerLine` hands out `plain-answer`. An operator messenger with a web transport collapses both mechanisms into `send`, and `chat.follow` stays as a read-only view of a conversation |
| Operator socket adapter: `packages/host/src/operator/*` (712 lines) + `operator.enabled` | Indirect: input from a browser | operator, 05c1f8b (2026-11-05) | yes | The console calls the core API over a Unix socket | `packages/console` client/hub/tailnet, the four `chat.*` services, `OPERATOR_EXTENSION` | medium: the socket protocol and its tests | remove | It is a source that is not an extension, so the host special-cases it. Once the row above is approved it is absorbed by one extension and has nothing left to do. Cost, stated: the SDK has no seam for an extension to expose its own request surface, so that seam is built or the console keeps a thinner socket |
| Built-in Executor: `builtin-executor.ts` (200) + `builtin-env.ts` + `builtin-self-check.ts` (48) | "Pivot runs with no extension at all" | operator, 71e440e (2026-11-05) | no, this request asks for the opposite | An install with zero Executor entries still runs a Ticket; the Durable extension, coding tools, per-Ticket work directory and filtered shell env live here | `executors.builtin.*` keys, `compose.builtinExecutor`, the self-check section, `migrate.ts` step 0 | medium: 250 core lines, one default entry in every config, and the migrate step that made `builtin` a key | remove | The file's own comment says it "is an ExecutorExtension without being an extension: nothing loads it". Keep exactly that capability and drop the geography: the same object as an in-repo extension carrying the `builtin` tag, defaulted in config |
| Skills, images and codemode: `executors.builtin.{skills,images,codemode}` + `host/src/skills.ts` (133) | The Executor's prompt and its `read` | operator, 15a2371 (2026-11-10) | no, same reason | An Executor Session that can see skills, read a large image, and run JS | `main.ts`'s two process-wide builds, the prompt's skill section renderer, `prompt-files.ts` assets | medium | remove | Assembling a model's prompt is the Executor's business, not the core's. This rides out with the row above rather than separately |
| Main compaction: `compaction.ts` (176) | 24/7 Main beside a bounded model window | operator, 5371714 (2026-11-04) | yes, kept by `.scratch/core-tools/review.md` on 2026-11-11 | Main never overruns its window, open work survives the cut | the snapshot's open-work policy | high | keep | Settled yesterday and this request does not reopen it |
| `retry` and `retry_ticket`: `retry.ts` (148) | Retrying a failed Ticket without new instructions | operator, db51c5e (2026-11-04) | unknown | 1 dev call, 0 production and 0 dev failure reports, an Executor switch that `deliver` does not give | RT/TR/QX tests, the TLA+ model in `verification/`, the tool description | medium: the state machine and a model re-run | ask | The earlier run asked whether `deliver` already covers it and the operator answered four other rows, not this one. The measurement points at removal (1 dev call, 0 failures) but agreement was never given, so this row is the question, not a proposal: does a failed Ticket need a rerun with no new instructions and an Executor switch, or does `deliver` cover it? |
| Operator CLIs: `status`, `check-config`, `prompts`, `setup`, `migrate` | Running and inspecting a deployment offline | operator, named directly in `AGENTS.md` | yes | `exit 78` on a bad config, the status read, the prompt layers, migration steps | `scripts/`, `docs/environments.md`, the verify skills | high | keep | `AGENTS.md` names them as the way to inspect a running Pivot; removing them removes the operator's only offline view |
| Supervisor and launchd: `supervisor.ts` (224) + `launchd.ts` (113) | 24/7 process ownership and live reload | operator, dd36e05 (2026-11-10), e2315d8 (2026-11-04) | yes | Generation swap, crash exit, healthy-period reset, rollback | `.scratch/live-reload`, `verify-environments` | high | keep | This is the host's work and already outside the core; the boundary here is right |
| Discord messenger: `extensions/messenger` (544 + 147 + 68) | The real input and output path | operator, d33e99f (2026-11-04) | yes | Every Trigger and every send in production | the e2e Discord journey | high | keep | Already an extension. The tag row below is all it needs |
| Watchdog: `extensions/watchdog` (181 + 111) | Noticing a stalled Ticket, a dead connection, a stuck Receipt | operator, d3c3df0 (2026-11-04) | yes | Notices into a messenger's home thread, timer Triggers through `receive` | `notice.ts`, `homeThread()`, the stall policy | high | keep | Already an extension, and already a Source, which is the shape the request asks for |
| The extension tag itself: `kind` and a config entry, and nothing that says builtin | Goal's third part: builtin extensions managed by tag | operator, this request (2026-11-11) | yes | Nothing yet: builtin-ness is a file location today | `compose.ts`'s builtin branch, `registry.ts`, `check:deps` | low: one field in the definition plus one dependency rule | simplify | `kind` already tells messenger from executor from watchdog. Add one marker (`builtin: true`, or a `tags` list) so the in-repo extensions and the four rows proposed for removal sit in one table, and have `check:deps` fail when the core names a builtin extension |

## Unverified, and what it would take

- Every "Bought" figure for rows other than `retry` is a reading of the code and call sites in this checkout, not a
  usage measurement. `usage.mjs` (the production and dev tool-call history the earlier review used) covers Main's tools
  only, so it says nothing about a host-side module.
- The claimed gain of the three removals — a core that names no capability — is unverified until the packages build and
  `npm run check:dev` passes afterwards. Nothing here is measured as a cost reduction.

Approval stop

- remove: Built-in Executor (`builtin-executor.ts`, `builtin-env.ts`, `builtin-self-check.ts`) → an in-repo extension tagged builtin, still the default Executor.
- remove: Skills, images and codemode (`executors.builtin.*`, `host/src/skills.ts`) → the same extension, not a row of its own.
- remove: Operator socket adapter (`host/src/operator/*`, `operator.enabled`) → absorbed by the console extension; the SDK seam for an extension's own request surface is built, or the socket stays thinner.
- simplify: Web operator's outbound bypass — `operator` becomes a messenger extension with a web transport, so `reply` and `send` carry the console's answers and `chat.follow` is read-only.
- simplify: The extension tag — one `builtin` marker in the extension definition plus a `check:deps` rule that fails when the core names a builtin extension.
- keep, unchanged: inbound seam, outbound seam, Main compaction, the five operator CLIs, supervisor and launchd, the Discord messenger, the Watchdog.

One owner question, no proposal: does `retry_ticket` stay, now that `deliver` resumes a finished Ticket? Measured use is
1 dev call and 0 failure reports; the cost is a verified state machine, so deleting it is only worth it if you say the
rerun has a home.

Rows 3 and 4 are one decision in two halves: approving the simplify and declining the remove leaves the console with two
outbound mechanisms, and the reverse leaves no messenger to send through.
