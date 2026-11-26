# Changelog

What changed for a person running Pivot, release by release. Each line names the commit that carries it; the commit
message says why and which tests or runs stand behind it. Releases are git tags (`scripts/deploy.sh <tag>` deploys one).

## Unreleased

### Added

- A check gate, `@pivot/agent-checks` (off unless the settings name it): before changing anything the Executor registers a check (a test or script file and the command that runs it) with `check`; Pivot runs it and accepts it only if it fails, and a ready report is accepted only when a registered check passes. One check per reading of an ambiguous request is allowed (one passing is enough); the report's evidence names which passed, which failed, and any check file changed after registration (`extensions/agent-checks/test/checks.test.ts`; no verify-pivot run).
- The `skills` entry's `readFirst` names one skill a Ticket's first message opens with: "Read the <name> skill (<path>) first and follow its procedure." (`extensions/agent-skills/test/skills.test.ts`, `builtin-executor.test.ts`; no verify-pivot run).
- A Ticket's first message carries the person's own message verbatim, copied from the Trigger, with the files and links it names, right after Main's brief; within the part of the message the brief gives this ticket, the message wins over the brief. Text from an integration (a webhook, a Watchdog) is labelled as such and never wins. Main's own reading goes in `create_ticket`'s new `assumptions`, shown labelled as Main's, so a brief that drops or bends a requirement no longer decides what the Executor (and its reviewer) works from. The Assignment carries `request`, `requestFrom` and `assumptions` for any Executor (`packages/core/test/builtin-executor.test.ts`, `create-ticket.test.ts`, `prompt-files.test.ts`; verify run `20261126-142355`).
- With the `skills` entry, a Ticket's first message lists every available skill with its path and tells the Executor to read the relevant ones, and the tools and reference docs provided, before it starts; the Executor's prompt says the same (`extensions/agent-skills/test/skills.test.ts`, `builtin-executor.test.ts`; verify run `20261126-142355`: the Executor read the seeded skill first and followed it).
- A provider failure no longer ends a working Ticket: the Executor's continues after `model_error` count only failures in a row (a run that got a working answer starts the count over, at most 9 per Assignment in all) and wait 60 s, 120 s, 240 s between them; a Main run that a provider failure ended is continued the same way instead of leaving the person's message unanswered, unless the failure is older than the whole backoff (`builtin-self-check.test.ts`, `builtin-executor.test.ts`, `main-retry.test.ts`; no verify-pivot run: a provider failure cannot be triggered live).
- A shell command an Executor runs without its own `timeout` stops after 10 minutes (`executorCommandSeconds`), and no call may ask for more than 60 minutes; a timed-out command keeps its output, and the result says it timed out and to pass a larger `timeout` (up to 3600 s); and Main only inspects: its `bash` runs allowlisted read-only commands only (ls, cat, grep, rg, find, sed line prints and the like; no git, no shell expansion, no leading variable assignments) and its `write`/`edit` refuse, both telling Main to call `create_ticket` (`mainAccess: "read-only"`, the default; `"full"` restores the old tools) (`extensions/coding-tools/test/command-guards.test.ts`; verify run `20261126-142355`: Main declined to run a command itself).
- Each request to a Ticket gets a fixed number of reviews (`rounds`, default 3), passed or failed, counted from the latest message of the person (an answer or follow-up starts a new count; a background job's end does not): each result says how many are used, a further `review` is refused, and a ready Report then needs the latest review passed with no file changed since, otherwise the gate asks for a blocked Report. Untracked tool byproducts (`.cache`, `.config`, `.local`, `__pycache__`, `.pytest_cache`, shell history and the like) no longer void a pass; a tracked file always counts. Trade-off: an untracked deliverable under one of those names (outside git, or new in git) is not in the digest either, so editing it after a pass does not void the pass. After a pass the Executor is told to keep the files and put the reviewer's notes into its report; only a failed review's defects are fixed (unit tests in `extensions/agent-subagent/test/gate.test.ts`, `digest.test.ts`, `requests.test.ts`, `review.test.ts`, `prompts.test.ts`; bench wiring trials on the same change).
- A review can no longer pass while a criterion is missed or unproven: the verdict is refused naming the ids, a fail may rest on such a criterion when its evidence says what was run and why it is not met, and the Executor's failed-review text lists those criteria with their evidence; a requirement the reviewer cannot show now ends at the round limit with a request for a person (unit tests in `extensions/agent-subagent/test/review.test.ts` and `prompts.test.ts`; no verify-pivot run).
- A review's digest follows only the files git lists (tracked, plus untracked and not ignored), so build and test output the repo's `.gitignore` excludes no longer voids a pass or shows as "Review changed the work" (unit tests in `extensions/agent-subagent/test/review.test.ts`; no verify-pivot run).
- A reviewer after the first judges the same criteria (ids and statements frozen from the first review that listed any; the
  graph still wins when one exists) and must account for every defect an earlier review left open, by its original id,
  as fixed, still open or invalid; a defect it does not account for stays open and a pass is refused while one is open
  (unit tests in `extensions/agent-subagent/test/review.test.ts`; no verify-pivot run).
- A Ticket's thread is named in the person's own language, and its id keeps a readable English slug that Main passes
  as `create_ticket`'s `slug` (`로그인 폼 버그 수정` → `login-bug-<id>`); a title with no English and no slug shows the bare
  id as before (`74b0e72`; verify runs `20261120-005734`, `20261120-013717`).
- An Executor can send news mid-work through `progress`'s `note` field (the brief's premise is wrong, a partial
  result is usable, the work will take far longer, a risky step is next). It reaches the Ticket's thread at once through
  Main, never counts as the result, and is bounded to 12 per period and 600 characters (`935227a`; verify run
  `20261119-172015`).

### Changed

- The console's right panel is split into tabs (Jobs, Models, Extensions), one shown at a time and read from the
  host when its tab is chosen; the chosen tab is kept between visits.
- In the console, the model and thinking buttons sit in the input's own footer, left of the hint and send, and
  Cmd+Shift+/ (Ctrl+Shift+/ off a Mac) or a click on the hint opens a searchable sheet of the page's shortcuts (`27ae81f`;
  `console-shortcuts.test.ts`, driven on dev's console).
- After a reboot the tailnet comes up on its own: when Tailscale is not up yet as the supervisor starts, the supervisor
  tries again every 30 s and swaps in a process that serves the tailnet once it is, instead of answering 403
  "this door serves loopback only" until the next restart (`packages/host/test/tailnet.test.ts`).
- The host's and the supervisor's log lines are stamped on the machine's own clock with its offset
  (`2026-11-19T22:33:48.450+09:00`) instead of UTC (`…Z`); state and JSON stay UTC (`5a04221`).
- In the console, a run starts folded for an Executor as it does for Main, and a folded run or a shut thought
  shows no thinking text: the run's line counts its thoughts, and a thought's text appears only when it is opened (`3d4a7b2`).
- A heartbeat reaches the thread at most once every fifteen minutes, as an interim report, instead of every three; a
  note restarts that window (`935227a`).
- With no `timeZone` in `config.json`, times a person or a model reads follow the machine's own zone instead of UTC. A
  written name, `"UTC"` included, still wins; state, logs and JSON stay UTC. Prod, which sets no zone, moves to `+09:00`
  on its next start (`f46d33e`).
- The page folds a run of steps to one line that still names its counts, its first error and its newest thought; one
  click on that line opens it to one row per step and the next shuts it. Main starts shut, an Executor open; cards and
  thoughts open on their own and stay open while the run streams. The three-level control and the `f` key are gone
  (`7264bdf`; verify run `20261119-151431`).

### Fixed

- The console's Models panel showed an empty list and "conversation must be main or a Ticket id": it asked
  `/api/agents` with no conversation, a route that now requires one, and read the catalogue off the answer's top
  level instead of `catalogue.items`. Its rows also stack, so a provider/model id is no longer cut to
  "opencode-go/deepseek-…".
- Main no longer fails its first `create_ticket` by sending `entry:<id>`: the triggerRef's shape is shown by example,
  and an unknown one is answered with what to copy instead of a pointer to a `receive` tool that does not exist
  (`b263167`; 2 of 3 runs failed first before, 0 of 3 after).
- A Ticket whose run sent a `progress` Report and was then cut off (turn limit, model error) no longer waits for ever
  with nothing running: the run counts as reported only when it says how it ended or asks the person a question, so it
  is nudged, and a cut-off run is continued up to three times before it reports `failed` (`4fbad8f`).
- A model picked on the page (Main's or the Executor's) is written to `config.json` and survives a restart; it
  used to be one conversation's setting that the next start overwrote. The Extensions panel and the Models view now
  write the file through one queue, so changes made together never undo each other (`3e45f8c`; verify run
  `20261119-135310`).
- Model requests record `pi.ai.request` spans and the `pi.ai.tokens` and `pi.ai.cost` metrics again; they had stopped
  on 2026-11-10 when the host started handing Durable pi-coding-agent's `ModelRuntime` (`690dd80`; seen live in verify
  run `20261119-133518`).

### Tests and verification

- The display zone is tested on every surface that shows a time: `read_health`, `npm run status`, Watchdog notices and
  the settings schema (`bdc525a`).
- The verify-pivot recipes expect `reply`-only answers (no `pivot.main-answer` span), answers split at 1,900 characters
  and Receipts that end `failed`; verify-ticket-periods is synced to `b0c3477` and states its real run time (`7dc794d`).
  The restart-recovery and follow-up journeys passed on these recipes in run `20261119-133518`.
- Delivery issue 02's acceptance 6, a send Discord refuses, is recorded as verified live by run `20261117-135739`
  (`aadea3b`).

## 0.1.0 — 2026-11-17

The first versioned release: `main` at `06089bb`. Nothing before it was versioned, so this entry describes what 0.1.0
holds, not every step on the way.

### Requests and Tickets

- A person @mentions Pivot in a Discord channel; Pivot reacts 👀, the Main Session decides to answer, open a Ticket or
  hand the message to an existing one, and a new Ticket gets its own thread and an `On it: <title> (ticket <slug-id>)`
  line (`1ca381b`, `9aefea1`).
- Each Ticket runs in its own Executor Session, the built-in one by default; several Executor entries can be configured
  and one is chosen per Ticket (`71e440e`, `ae63fba`).
- A follow-up in a Ticket's thread is delivered to the open Ticket or resumes a finished one under the same id
  (`1ca381b`).
- An Executor can ask a question or say it is blocked, and the person's answer reaches it (`a5b9c30`); a Ticket can be
  stopped and retried (`db51c5e`); a progress heartbeat shows while an Executor works (`98d7260`).
- Every answer a person reads is a `reply` call; core never posts a Main run's own text (`928bd05`). An answer longer
  than Discord allows is split at 1,900 characters, and a send that fails 8 times ends `failed` and is listed by
  `npm run status` and `read_health` (`b0c3477`).
- Main holds the coding tools too. A shell command holds Main for at most 30 s, then keeps running as a background shell
  job that the page can list and kill (`84dc769`, `55d0fdb`, `b4068b5`, `a5511b7`).

### Running it

- One settings file, `config.json`, with path-named errors and exit 78 on a bad one; `npm run check-config` checks it
  offline and `npm run status` reads state without writing (`c58006b`).
- Model providers and logins are Pi's own (`~/.pi/agent/auth.json`, `models.json`) (`780d345`).
- One `AGENTS.md` per role, Main and Executor, plus project `AGENTS.md` files and a generated environment section
  (`df55353`); prompt files and `config.json` apply while Pivot runs (`f0e11c1`).
- Times in text a person or a model reads can be shown in a configured zone (`98d7260`).
- One HTTP server serves the page (sessions on the left, settings and the Extensions panel on the right) and the API,
  published on the tailnet when `server.tailscale.enabled` is set (`9b239b6`, `ea315c2`, `11ae6ca`). A swap starts the next
  process before the old one lets go of the database (`508cfb2`).
- Recovery after a crash: open Tickets continue, messages posted while Pivot was down are caught up, and committed sends
  go out exactly once (`b2bf592`).
- A Watchdog raises notices for a stalled Ticket, a lost connection and a stuck Receipt (`d3c3df0`, `bad78de`); Main's
  context is compacted without losing open work (`5371714`).

### Removed

- Fan-out routing and handback (`9f2bf80`), the Unix-socket operator server and the separate console process
  (`1bf3cb2`), and the three per-layer prompt files that one `AGENTS.md` per role replaced (`df55353`).
