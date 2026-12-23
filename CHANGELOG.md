# Changelog

What changed for a person running Pivot, release by release. Each line names the commit that carries it; the commit
message says why and which tests or runs stand behind it. Releases are identified by Git tags.

## Unreleased

### Added

- With Anthropic credentials in Pi, you can select Claude Opus 5.6 (`anthropic/claude-opus-5-6`) directly in Pivot. The Pi 1.11.0 upgrade keeps your existing model choices.

- Main questions now explain the goal, progress, issue, evidence and recommendation on the recorded card. Reply on the card or use its visible numbers in chat. Typing an internal question id in a message no longer closes a question.
- The Inbox keeps open Main and Ticket questions across history pages and shares read and later marks across browsers. Opening an older Main question brings its answer card into view (#754).

- Completion Reports now lead with visual evidence or say plainly that none exists. A new `completion/1` Report's `body` must start with a meaningful `picture` (screenshot file, comparison chart, Pele diagram, sequence or focused diff), a focused `changed` diff, `commands` with observed output, or a Markdown table; when no truthful visual exists, including failures before anything rendered, body[0] is a Markdown block with `visualEvidence:"unavailable"` and a concrete reason, so no picture is fabricated and the refusal names the exact fix. The Console shows the concise outcome summary first, then that visual lead immediately, then detailed progress; limits/decisions follow the details and the evidence fold stays last, without metadata interrupting the order. It renders the completion preview as a compact before/after comparison, folds raw observations, command output, long changes and file lists by default while keeping complete verbatim evidence one disclosure away, and removes observation duplicates from the global evidence fold. Historical plain and legacy Reports keep their order and text fallback (`packages/core/test/report-visual.test.ts`, `report-visual-surface.test.ts`, console `report-visual.test.ts`, `report-visual.e2e.test.ts`).

- Main and Ticket questions share the Console Interview card. Main can send the recorded wording once to the originating chat, where the owner can reply with a number and a comment. Remaining numbers stay fixed after partial answers.
- Questions in a chat thread carry fixed numbers, and the channel owner can answer with that number: a strict `2` (or `2: comment`) closes the Ticket's single open question and hands the chosen option to its Executor without a Main round trip. Text outside the grammar stays an ordinary message, a reply to an older card generation closes nothing and leaves one line naming the open numbers, and a duplicate delivery closes and replies once. The Console draws the same canonical number beside each choice. Configure the messenger's `ownerId` to authorize the person (`packages/core/test/card-answer.test.ts`, `extensions/messenger/test/card-answer.test.ts`, `packages/e2e/test/messenger/card-answer.e2e.test.ts`).
- A Ticket file path written in an answer or a Report opens in the Console: a relative path inside that Ticket's conversation or Report (and a Report's own page), and an absolute path under the instance's ticket root in Main's conversation, become a link. Tapping one reads the file through the host and shows it by its kind: HTML in a frame that runs no script, an image inline, Markdown rendered (a relative path inside it resolves against its own folder), anything else as text. A path in code, a fence or a link stays as written, and a file that is missing or outside the folder leaves a note rather than an error (`packages/e2e/test/console/file-links.e2e.test.ts`).
- Main keeps pending decisions and explicit scoped approvals in a durable ledger instead of conversation context. A pending request records its source, scope, resulting action and linked question, and answering that question only moves it to answered, never approved. An approval is a separate record made from an unambiguous person's message with a verbatim quote; before acting, Main checks it against the exact action scope (another pull request, a back-merge, a restart or any unrelated work is refused) and marks it used or revoked. A new Main tool `decide` records these transitions and `read_decisions` lists them; the Console folds the ledger snapshots into a decisions row. The records survive compaction and `/clear` (`packages/core/test/decisions.test.ts`).
- Main's questions to a person are records with short ids (`m1`, `m2`, …) instead of prose, so a batch of several questions comes back one answer per id: a new Main tool `ask` opens one record per question (with the question options shape a Report's interview uses), a person's message that names an id closes exactly that question, and `ask`'s `answered` or `withdraw` closes one the person answered in prose or Main no longer needs. A message that names no id while more than one question is open reaches Main marked ambiguous rather than mapped by position. A new `read_waiting` tool and the Console's "답을 기다리는 질문" list show every open question, Main's and the Tickets' together, oldest first, with each id, age and source; answering a card in the Console posts the answer with its id. The records live outside Main's context, so a compaction or `/clear` keeps them.
- A Ticket file path written in an answer or a Report opens in the Console: a relative path inside that Ticket's conversation or Report (and a Report's own page), and an absolute path under the instance's ticket root in Main's conversation, become a link, whether written bare, in a code span or as a relative Markdown link's target. Tapping one reads the file through the host and shows it by its kind: HTML in a frame that runs no script, an image inline, Markdown rendered (a relative path inside it resolves against its own folder), anything else as text. A fenced block and an external link's own label stay as written, and a file that is missing or outside the folder leaves a note rather than an error (`packages/e2e/test/console/file-links.e2e.test.ts`).
- `pnpm --filter @pivot/host run usage` prints the submission queue wait by kind (a Report, a person's message, an inbox note, a job's end, a Watchdog's notice): how many submissions were placed, how many of them waited, their p50, p90, p99 and max, and how many waited over 5 s, read from the `pivot.submission` records (#724). A `done` record no longer repeats `wait.ms`: its time from admission is the run that answered, not a queue wait.
- `models.cacheKeeper` (off by default) keeps an Executor run's prompt cache from going cold while its tool call runs: 90% of the cache lifetime after a tool-call response, the host replays that request with a one-token output cap, only when the payload is byte for byte the same apart from the cap, only while the run is live (a finished Ticket, a final answer or 30 minutes end it), and never while a provider is limited. A warm's spend is counted in the totals and listed apart by `pnpm --filter @pivot/host run usage`, which also shows the cold rewrites after a gap over 5 min it exists to remove. Off, the model path is unchanged.
- A schedule says in the chat why a round was skipped: the Ticket it wakes was waiting for a person's answer, had already taken its limit of messages for its period, or Pivot was closing. The line names the next run in the schedule's own `YYYY-MM-DD HH:MM` wall clock, the skipped round is counted on the schedule by reason (stale, busy, capped) and in `schedule_list` and health, and a one-shot whose only round was refused ends as undelivered instead of vanishing. A fire's `when:` and `next:` and the schedule tools read the same wall clock rather than an ISO timestamp (`extensions/schedule/test/sweep.test.ts`, `extensions/schedule/test/tools.test.ts`, `extensions/schedule/test/parse.test.ts`).
- Parallel Tickets changing the same file say so early. `create_ticket` adds a `warning:` line to its result when the brief names a file another open Ticket's branch or an open pull request already changes, and an Executor asks the new `check_overlap` tool before it merges: the answer names each shared file and the work that changes it. A shared file is a warning, never a conflict and never a block.
- Enable **emphasis** in Settings → Extensions to highlight status markers such as `{{Done}}` in the Console and read `[Done]` in messenger replies. Code, links and stored conversations keep their original text. The extension is off by default.
- **emphasis** markers can be written in the reply's language. The extension ships a Korean word for every one of its 57 markers and nine lead-ins (`{{완료}}`, `{{확인 필요}}`, `**조치:**`), rendered as the same badge, level and bracketed word; English works as before, an unknown word stays plain text, and another language is added as data on the same term.
- One emphasis system covers Main's replies and Reports on every surface: a structured Report's state, observations, limits and decision are emphasized even when the writer wrote no markers, without repeating a marker the writer did write; Main conversation, Ticket conversation, the standalone Report page and messenger read the same vocabulary. Another language writes `{{level: word}}` without registering words (for example `{{ok:完了}}`), turning the extension off restores the plain labels, and a reload keeps them.
- Every drawn emphasis marker now starts its own line as the first visible content of Main answers, Executor Reports, automatic structured labels and messenger replies: a marker group after actual prose breaks before its first marker, consecutive markers at a line's start stay together with single spaces (for example `{{구현}} {{직접 확인}}`), a marker-led list item drops its bullet or dash, and the text's own line breaks stay. Code, links, paths, literal output and table cells keep their text and structure (Discord keeps a pipe table row on one physical line), and stored text is unchanged. The Console refreshes live view catalogs on a follow opening or focus, so a host restart or a failed first `/api/access` read draws Korean aliases as badges instead of raw `{{완료}}` markers (`packages/console/test/view.test.ts`, `extensions/messenger/test/view.test.ts`, `packages/e2e/test/console/emphasis.e2e.test.ts`).
- Investigation records answer where a message went wrong without reading the databases by hand: each message's chosen and resolved input mode and where it was placed, how long it waited queued, its run's tool result shape, provider retries and why a Ticket sat idle. `telemetry.profile` keeps content out of records by default; `dev` adds a short text sample for test instances.
- A process swap is readable from records instead of log lines: every handover stage appends to the handover journal with its swap id, timing and failure, and the host records how long a drain waited, what held it, event loop delay and SQLite commit contention as metrics.

- The Host API exposes editable extension settings, rejects stale saves and separates panel reads from approval and execution of privileged actions.
- The built-in Executor now shows decisions, comparisons and observed results inline. Question cards show recent work and each option’s trade-offs. Main can forward the original Report and evidence to a messenger without retyping it.

- Executors can include the work completed, the point of decision, evidence, a recommendation and each option’s pros and cons in a versioned question. Pivot keeps this context on open questions and in Report history.

- The Console shortcut list shows whether Enter and Option/Alt+Enter send as `steer` or `queue`, and updates when the default changes.

- Main can hand its own context or follow-up to a Ticket's Executor without waiting for a person's message: `deliver` with `mainNote` names the Ticket and reaches the Executor marked as Main's, never as the person's words, and the Ticket's history keeps it as Main's. A completed or dropped Ticket still reopens only for its own deliverable.

### Changed

- Main question cards keep comments with a selection and send the question reference separately. Numbered replies use the printed slots on a single card, including after a partial answer. Mentioning a question in ordinary prose no longer closes it.
- Main and Ticket question cards now use the same wording, recommended choices and outcomes. A reminder keeps the original reply number after another question closes.
- Report and Interview surfaces are built on the official A2UI libraries instead of a hand-written copy: `@pivot/a2ui` owns Pivot's two v1.0 catalogs (the same components and props, as strict schemas) and the gate Core reads every stored surface through, the Console draws them with `@a2ui/react`, and every stored surface — including Reports written before the change — reads with its component ids normalized to the UAX #31 form. Nothing changes on screen (`packages/a2ui/test/`, console `a2ui.test.ts`, `report-surface.test.ts`, `packages/e2e/test/console/report-surface.e2e.test.ts`).
- The Console composer no longer shows the visible shortcut hint line under its field at desktop or phone widths. Esc, Enter, Option/Alt+Enter and Shift+Enter keep their shortcuts, and the searchable shortcut sheet still opens with Cmd/Ctrl+Shift+/ (`input-mode.e2e.test.ts`, `commands.e2e.test.ts`).
- The console's desktop frame keeps its status bar along the window's bottom: a 28 px bar under all three columns holding the one connection, Health board summary and tailnet address, so the left sidebar ends at the bar's top edge again. The sidebar's foot keeps the brand, the instance, usage, the theme and settings on one line, and the phone's left drawer foot is unchanged (`desktop.e2e.test.ts`, `status.e2e.test.ts`).
- Main's own questions now draw as Question Report cards in the Console, with the same kind badge, question text, numbered choices and predicted results, recommendation, trade-offs, free-text answer and answer state as an Executor's question Report. Main's record ids and its decision/approval ledger stay out of the default transcript and live in each card's expandable history (or one folded ledger row when no question card owns them); pending, answered, approved, denied, used, revoked and withdrawn states appear as compact flags on the card and update in place instead of being appended as raw prose rows. An open Main question also arrives in the Inbox's 새 도착 as a Question Report arrival: unread until opened from its row (which focuses its Main card), read afterwards, and gone when answered or withdrawn, with no duplicate card in Main. Records with no question card sit at their own time instead of being pinned under a later Main reply, and answering a Main question never handles an armed legacy Ticket Report. Historical `pivot.question` and `pivot.decision` entries still load and fold, and a Ticket's open questions keep the separate waiting list without duplicating Main's (`packages/console/test/fold.test.ts`, `render.test.ts`, `inbox.test.ts`, `state.test.ts`, `packages/e2e/test/console/waiting-on-you.e2e.test.ts`, `main-question-report.e2e.test.ts`).
- The tuning guide gives a measured background-compaction start for Main, `runtime.compaction.backgroundPercent: 30`. Main's compaction writes its durable Ticket snapshot with no model call, so an earlier start halves Main's model cost and its cold cache writes on the same data, and every summary carries the same live Tickets and `read_tickets` fallback.
- The built-in Executor's runs have no turn limit by default, so a Ticket that needs more than 120 tool rounds finishes in one run instead of being cut off and restarted (2,137 of 6,848 rounds ended at the old limit). `executors.builtin.maxTurns` still sets a limit, continued up to three times before a failed Report. A run that sends the same tool calls for 8 rounds in a row is steered, then ended at 16, the way Main's loop stop already works.
- The Watchdog counts a stall from the Ticket's newest Executor entry and Report, not from the last Report alone, and notices one silence once: a Ticket that was working or was handed work within 30 minutes no longer raises a stalled notice.
- Main reopens a finished Ticket only when the message continues or corrects what that Ticket delivered. New work on the same topic opens a new Ticket that names the earlier one. Candidate cards now show the Ticket's goal so Main can tell the two apart.
- Report links open the body directly, including interim updates. The Console reuses Reports received live and fetches older ones individually without paging through Main.
- Question Reports now show the Report context as document prose, with a compact answer reminder beside the status and a light accent on short questions. Existing choices still send through chat (`report-answer.e2e.test.ts`).

### Fixed

- Selecting an explicit approval option on a Main question now records its scoped approval once, even with several questions open. A withdrawn queued reply grants nothing.
- `read_waiting` now lists questions asked at the same instant in numeric sequence, so `m10` follows `m9`. A repeated Ticket question keeps its original place when a later Report carries its answer form.
- Ticket creation and `check_overlap` warn when open pull requests could not be checked and still show local overlaps. The next check retries failed reads immediately (#747).
- Overlap warnings include files changed only by an open PR even when another Ticket holds its branch. Files changed in both places appear once under the Ticket (#760).
- Checkout updates now rebuild the Console and replace the host together when the shared A2UI catalog changes. Restart the supervisor once after installing this update so it recognizes the new package.
- Report file pictures resolve inside the Ticket's own directory for git and non-git Tickets: a git Ticket's attachment in that directory or its worktree, and a legacy attachment path relative to either, read the same file on the Console route, with the Ticket directory winning a collision. A new Report refuses a file picture whose path is missing, not a regular file, or leaves the Ticket's directory through traversal or a symlink that points outside it; stored Reports keep their text and pictures. The Executor prompt names the Ticket's directory beside a git worktree's work directory and tells the model where Report attachments belong (`packages/core/test/ticket-files.test.ts`, `packages/core/test/report-attachments.test.ts`, `packages/host/test/server-file.test.ts`, `packages/e2e/test/console/report-picture.e2e.test.ts`).
- An automatic input queued behind a Main run stops waiting for the whole run once that run has outlasted a 10 s wait budget: a Report, an inbox note, a job's end of Main's own and a Watchdog's notice then join the run at its next boundary, the way a steered message does, and `pivot.submission` records the mode each admission was made with. A person's own message keeps `input.mode` (steer joins the same boundary, queue waits for the run). Measured over 2,721 Main admissions (2026-11-26 to 2026-12-15): an inbox note waited p50 11.5 s and p90 22.9 s and Main's own job's end p50 20.5 s and p90 1.9 min, the rest of the run each time, while a steered person's message waited p90 0 s; Main's runs are p50 7.0 s and p90 21.5 s, so the typical run is never interrupted.
- A swap that stalls no longer keeps the public port waiting for minutes. Past a 20 s hold budget the port answers the retryable 503 `handover` and the handover gives up the waiting it still can: before the database is released the generation that was serving resumes and keeps the port, and after it the candidate is stopped and the previous generation is recovered, so one generation still owns the database either way. Measured holds on the 2026-12-15 snapshot are p50 6.6 s and p90 10.8 s, so an ordinary swap never reaches the budget.
- A Report that uses its full ordered body with a question's context is accepted: Core's own context blocks no longer count against the 24-block input budget, and the assembled body is bounded by the stored surface limits (64 KiB and 2,000 nodes) instead.
- A blocked Report that turns an open question blocking relays that question and its choices with the Report, in the thread that asked it, instead of relaying a Report that leaves the person waiting with no word of what for.
- Turning Emphasis on or off no longer posts a pending Discord message twice: a retry and its confirmation read the same rendering of the first attempt, including after a restart.
- The idle-time records include the waiting time of a Ticket's period after a retry, instead of reading the retried period as busy from its first commit.
- A schedule whose standing brief starts work can start Tickets again. The triggerRef Main copies from a schedule's fire now resolves to the fire that was received (it named a message nobody received, so `create_ticket` answered `unknown_trigger`), and a schedule set with a brief that starts work carries that permission: a fire says whether it may start Tickets, and the core refuses one that may not. Other schedules still only wake Main or their Ticket, and coming due never approves a merge, deploy or publish.
- Job ends that arrive while a Ticket's Executor is still working reach it as one message at the next request instead of waking a turn of their own for each job: one turn reads every job's result, each result text is there once, and a finished job is noticed within a fifth of a second of its exit. A job's end now also lets a short command still running in the Executor's own Bash call finish in that call, as it already did in Main.
- A provider rate limit or overload now backs off once for every conversation that shares it: Main and parallel Tickets wait out one window (a retry-after when the provider names one, else 15 seconds doubling to a 10-minute cap) and continue when it opens, instead of each retrying four times and failing. The person gets one message when the provider stops and one when it answers again, in the Console's Main view and in the messenger; queued Main messages and Tickets finish afterwards.
- A provider refusal that is not a rate limit, such as an Anthropic 403 permission error for an organization or a rejected login, now tells the person what to check in Console Main and the messenger, once per episode and once when it answers again, and is not retried like a 429; the notice never carries the provider's error text.
- A short foreground Bash command in Main now ends in the same call when a Report or another job's end arrives, instead of moving to a background job at once. A person's message still moves it to the background immediately.
- Editing a validation schema such as a Report body's no longer holds a dev sync as a one-way DB change. Only a migration or storage change holds, and a held update names the block and the files behind it.
- A refused Report now tells the Executor how to fix the call: a body or completion schema refusal names the allowed block shapes and the missing `completion/1` field, an accepted progress Report names when the next one is allowed, and an identical progress Report is ignored as identical instead of refused for the interval.
- On macOS, saving one Core file no longer starts a loop of process swaps. The supervisor waits for slow extension reloads and retries an incompatible Console page after a Host edit. A running supervisor picks up these fixes on its next restart.
- The Console build cache keeps four recent pages and protects an approved update. Update controls explain manual steps and stop offering cancellation once a restart has been dispatched.
- Managed updates use the running installation's directory. If retaining the previous release fails after activation, the new service stays up.
- Recurring schedules keep their edited time zone and respect cancellation during delivery. Health reports only pending work overdue by more than three sweep intervals.
- Discord reconnects respect quiet watched channels' saved baselines. Empty tool failures in Anthropic history no longer prevent the next turn.
- Report answers honor the send shortcut. Queued replies can mark their Report handled after the tab closes, and queued Executor messages stop blocking Console updates once placed.
- Reconnecting Main refreshes the Ticket list. Following an unknown Ticket link no longer adds an extra browser history entry.
- Dev sync preloads dependencies in one standby process, retries moving checkouts, resumes durable runs across handover and limits how long connections wait. The Console shows one action for the displayed revision.

- Question Reports now show the Report context as document prose, with a compact answer reminder beside the status and a light accent on short questions. Existing choices still send through chat (`report-answer.e2e.test.ts`).

## 0.4.4 — 2026-12-14

### Before updating an installed copy

Pi 1.10.0 upgrades `pivot.sqlite` from schema 2 to 3. Close every Ticket and pause incoming work.
Use the standalone `scripts/pivot.mjs` launcher from the verified v0.4.4 commit if your launcher lacks
`--approve-migration`. Preview with `pivot update v0.4.4 --dry-run`. To approve the one-way conversion and
service restart, run `pivot update v0.4.4 --approve-migration v0.4.4` from your terminal.

Keep the backup of both databases and settings. Once work resumes, Pivot refuses automatic restoration.
If you need to return to v0.4.3, stop the service and restore the pre-upgrade snapshot with the old release.
Restoring discards later writes. `pivot rollback` alone cannot undo the conversion.

### Added

- During a model or compaction retry, the wait reason shows the scheduled start and end in the configured time zone, including after reconnecting.
- Main’s reply reminders can reload through the `reply-policy` extension. A running turn keeps its original wording.
- If the release recommendation fails or names an unauthorized version, the Console keeps release details visible and disables Update.
- On an installed copy, Update applies the displayed published release and warns before restarting the service. The Console and `pivot update --result` show the same outcome after restart.
- In a supervised dev checkout, one Update press prepares the displayed commit, waits for work to finish and verifies the active generation. Choose Later before handover to cancel. Reopening the Console shows the same request and any recovery result.

- Settings → Extensions offers optional [device notifications](docs/architecture/extension-points.md#device-notifications) for questions, blocked work, completed Reports and failures. Register browsers individually or enable banners on the host Mac. Schedules, available updates and memory warnings are opt-in.
- The console sidebar now opens [Usage](docs/architecture/console-ui-names.md#usage-page). Host resources separates machine and Pivot process CPU and memory. AI models shows calls, tokens, cache reads and writes, and estimated cost by model and role.
- Settings → Extensions lists bundled packages before setup. Messenger shows its setup command. Schedule and Watchdog
  start off and can use an enabled messenger for notifications. After the next host start, the `schedule` entry gives
  Main `schedule_set`, `schedule_list` and `schedule_cancel` without the former `_schedule` suffix. Other entry IDs
  keep their suffixes. Switching Schedule off keeps its saved schedules.

- A person's own message can join a turn that is already going instead of waiting for it: `input.mode` in the settings
  file is `queue` (wait for the run to end, the default and what every message did before) or `steer` (be read at that
  run's next tool boundary, so the words change the course of the run being watched), the Settings page's Input section
  writes the same key and applies it without a restart, and the choice reaches the Main Session and a Ticket's Executor
  alike. A delivery to an Executor carries the mode in `Delivery.whenBusy` of the extension API, so an Executor that owns
  a Durable conversation hands it to `submit` rather than deciding for the person
  (`packages/core/test/input-mode.test.ts`, `packages/host/test/input-panel.test.ts`).
- One message can take the other way than the setting: Option+Enter (Alt+Enter) in the composer sends that message with
  the mode `input.mode` does not use, exactly as pi's Alt+Enter follows up instead of steering, and it works the same way
  to Main and into a Ticket's Executor. The message's own mode is a field of the call (`mode`, `other` for the opposite),
  so the composer shows Queue or Steering above the field until the conversation takes each message. The panel scrolls
  after three messages. Use × to cancel one waiting message or the pencil to recall it beside the current draft. Both
  actions wait for Main or the built-in Executor to confirm withdrawal (`packages/e2e/test/user/withdraw.e2e.test.ts`,
  `packages/e2e/test/console/pending-input.e2e.test.ts`).

### Changed

- Supervisor code, protocol and boot settings changes require a separate service restart. An installed update announces the restart before activation.
- Compatible Console saves update open tabs without restarting the host. Each tab waits for drafts and sends to be safe, keeps its original assets, and returns once to the previous page if the new one cannot boot.
- Supervised restarts wait for replies, jobs and scheduled deliveries to finish. New requests may receive a retryable response during handover. If the replacement fails its checks, the supervisor starts the saved host and Console after confirming the replacement has exited.
- Checkout updates prepare the approved commit and dependencies separately. Restart reuses the verified Console build.
  Canceling preparation leaves the running checkout alone. Dependency changes require a manual update.
- Checkout updates stop if the selected channel moves after the check or the branch no longer tracks it. The dev
  watcher keeps the host running for Console edits and waits for a matching install after lockfile changes. Schema,
  supervisor, protocol and unrecognized changes need manual review.
- Pivot now uses Pi 1.10.0. Large photos use Pi Images for decoding and shrinking. Tiny images still get a short edge of
  at least 200 pixels. Pi recognizes more transient failures and OpenCode Go's request size limit, so a retry after
  that refusal can compact first. When a stream failure also says the request exceeds the model's context window,
  Main and Executors compact if possible and never retry the unchanged oversized request. A stream failure alone still
  gets Pi's normal retries. Check configured models before switching (`radius/balanced` was retired).
  Finish every open Ticket and pause inputs first. An ordinary restart refuses a pending database upgrade. Approve the
  offline conversion separately. Pivot backs up both databases and settings, then migrates and reopens private copies
  before it touches the originals. See [recovery instructions](docs/environments.md#recovering-a-checkout-after-the-pi-110-upgrade).
  Opening `pivot.sqlite` upgrades its schema from 2 to 3. Durable also advances `pi.live` to 4 and `pi.tool` to 5.
  Pi 1.7.0 refuses the upgraded database. To go back, restore the pre-upgrade snapshot with the previous release while
  stopped. `pivot rollback` alone cannot restore that snapshot. Later changes are lost on restore.
- Once an update is ready, the console explains the restart once and lets you apply it now, after work, or later.
- After a rollback, Schedule leaves reservations from a newer schema untouched. It stops firing them, reports the store
  as down and explains the version mismatch in its tools (#605).
- The chat box now sits directly on the Main, Ticket and Report pages without a full-width divider or a separate Report footer background.
- The `후속 요청 N` count on Main's head is gone: it counted follow-up requests this page sent from a Report's document,
  which told a person nothing they could act on. Sending a follow-up from a Report, handling the Report, and Main's
  conversation refreshing all work as before.
- The header's update chip now updates a checkout by a person's own choice, in two steps. It follows one channel —
  `main` for an installed release, `dev` for a development checkout, or whichever `update.channel` names — and shows the
  channel's newest version, what is installed or checked out here, and the version the running process was started from,
  so a checkout that is current while the process runs older code says 재시작 필요 instead of 새 커밋. A press fetches,
  fast-forwards, runs `pnpm install --frozen-lockfile` when the lock changed and builds the page into a staging directory
  it discards, so the live page stays the one the running host serves, and the running process is untouched: the popover
  then offers 지금 재시작, 작업 종료 후 재시작 (which waits until no Ticket is `working` and no compaction runs) or 나중에,
  which takes a queued restart back. The pull's own files are held off the supervisor by
  `<PIVOT_HOME>/bot/state/update.hold`, so nothing is swapped in before the choice, and a failed install or build keeps the
  running process and reports the command's own words to retry. A tree on another branch, with local changes, or with
  commits of its own is refused with the reason; a release installation hands its update to `pivot update`, which stages
  the published artifact and activates it safely (`packages/host/test/update-apply.test.ts`,
  `packages/host/test/update-check.test.ts`, `packages/console/test/update.test.ts`).

### Changed

- Settings / Models identifies the built-in Executor's model and offers its supported thinking levels when it inherits
  the Executor level. Changing the level keeps both model settings intact (#535).
- An Executor's Report language is now one line of the Ticket's own prompt (`Report language: Korean (ko).`) instead of a
  full instruction carried on every Assignment and every follow-up message, and the rule it serves is written once in the
  Executor's prompt. A Ticket keeps its language through a compaction, a resume, a retry on another Executor and a restart,
  the follow-up reaches the Executor byte for byte as the person wrote it, and two Tickets never share one language: the
  line lives in each Ticket's own conversation, which every model call reads and no compaction takes away
  (`report-language.test.ts`).
- The update chip's popover closes when a person clicks anywhere else on the page, or presses Escape, instead of only from
  its own summary; a click inside it still keeps it open (`packages/e2e/test/console/update.e2e.test.ts`).
- Long checkout updates keep the clone locked. Canceling and requeuing a restart now honors the last choice,
  refused launches and restarts can be retried, and a foreground host asks for a manual restart. An open Console
  hides the update chip when a rollback restores the read-only API (#613, #610, #611, #612).
- A Report's follow-up request keeps the Report's own tab, so several instructions can follow from the same place
  without the page moving, and that tab leaves by itself once the person opens another tab or another Report: only the
  tab they left closes, the view they opened stays, and a request that landed after they had already moved on closes
  the tab they left behind. A send that failed, a Report nobody sent from, the tab they are still on and a pinned tab
  change nothing, and 확인함 still closes its Report on the press
  (`packages/console/test/report-tab-close.test.ts`, `packages/e2e/test/console/report-tab-close.e2e.test.ts`).

### Fixed

- Bash reports `(no output, exit 1)` with the actual exit code when a command fails silently. This keeps an empty error result from blocking later messages in the conversation. Silent successes show `(no output)`.
- “Apply after work” restarts once working Tickets and Main compaction finish. If Pivot cannot check the work,
  the update panel explains why and lets you retry.
- Withdrawing or editing a queued follow-up leaves the Report unanswered. A Report can retry loading older history,
  and question documents show the same kind as the Inbox (#614, #604, #561).
- Reloading a tab restores its own text alongside its held logs. Overlapping edits reserve space for recalled images
  before withdrawing a message (#629, #615).
- Area shortcuts follow the desktop skip link. Answers behind a phone drawer count as unread until Main is visible
  again (#584, #585).
- Canceling a refused restart clears its pause marker (#622). AI model usage keeps recorded totals across pending
  polls and thrown failures (#633). Main computes its compaction start with the model's reserve and recent context (#600).
- The Extensions panel can list and save relative packages that load at startup (#593). `pivot prompts` shows
  each role's skills even when the skills entry has a custom ID (#603).
- A ready Report can no longer finish a later Assignment while its done-when check runs. Invalid submissions skip the
  command, and after five refusals the next submission keeps the fifth result. Main distinguishes Pivot's measurement
  from the Executor's evidence, which can quote malformed diagrams verbatim (#594, #598, #592).
- The console keeps long pastes across reloads and warns when storage is full. Switching to a question answer keeps
  unsupported attachments in the draft. Image pastes share one message limit, show partial refusals, and leave only
  new pictures after a successful send (#551, #552, #553, #558, #559, #602).
- Discord now retries a channel's first live message if Pivot could not accept it after a failed startup read.
  A pending retry of that read no longer blocks delivery or leaves the channel marked behind
  (`extensions/messenger/test/catch-up.test.ts`, #587).
- Main shows Reports in acceptance order, so a queued progress update cannot replace a later idle state on a folded
  card (`progress-report.test.ts`, `main-report-groups.e2e.test.ts`).
- Folded runs count only successful file changes. Different paths count separately even when their shortened labels
  look alike (`fold.test.ts`).

## 0.4.3 — 2026-12-13

### Added

- An extension keeps durable state of its own: `SourceContext.store` holds one JSON value per key, read and replaced
  inside one commit and written back after a restart, with a byte budget for the entry counted over all its keys together
  rather than per key. A value that is not strict JSON, one over the budget, and a document a newer Pivot wrote are each
  refused with a reason a caller can act on instead of being stored or cut, and no entry reaches another entry's value —
  a Watchdog is given one that refuses (`packages/extension-api/test/store.test.ts`,
  `packages/core/test/extension-state.test.ts`).
- A Source can hand one Trigger to a Ticket that already exists (`SourceContext.deliver`), which is what a schedule needs
  and what raising a Trigger for Main could not do: one recorded Trigger deduped by the entry and its id, one line in the
  Ticket's ledger, a resume of an ended Ticket and a refusal for a stopped one. Two limits belong to the Source alone, so a
  person's own message into a Ticket is never counted or refused: a Ticket waiting on a person's answer refuses an
  automatic follow-up, and one Ticket period takes at most twenty Triggers from one Source
  (`packages/core/test/extension-delivery.test.ts`).
- A schedule the person sets keeps a time and wakes one Ticket, or Main, when it comes: the new `@pivot/extension-schedule`
  entry stores its schedules through the core's new extension store, fires at most once per due slot (a repeated look at
  one slot repeats its id, so the core dedupes it), and folds every slot missed while Pivot was down into one fire that
  says how late it was and how many it stood for. A fire carries `[event schedule …]`, when it was due, where it goes next
  and the person's brief, and a Ticket that was stopped ends its schedule with one line to Main. Times are rendered in the
  deployment's zone; the entry has no Console surface yet, so the sentence and the listing are where a person reads it
  (`extensions/schedule/test/sweep.test.ts`, `extensions/schedule/test/contract.test.ts`,
  `packages/core/test/extension-state.test.ts`, `packages/core/test/extension-delivery.test.ts`).
- A schedule reads the words a person actually said rather than a cron line — `in 30m`, `30분 뒤`, `tomorrow 9am`,
  `내일 9시`, `every 2h`, `2시간마다`, `every weekday 8:00`, `평일 8시`, `매주 월·목 9시`,
  `평일 9시~17시 30분마다` — and refuses everything else with the shapes it does take, so Main asks again instead of
  inventing a rule nobody asked for. A wall-clock rule is calendar arithmetic in the schedule's own zone, so `08:00` stays
  08:00 across a zone change (`extensions/schedule/test/parse.test.ts`, `extensions/schedule/test/next-due.test.ts`).
- Main sets, lists and cancels a time with `schedule_set`, `schedule_list` and `schedule_cancel`, and they are Main's
  alone: an Executor's bundle carries none of them, so an Executor cannot give itself a follow-up. `schedule_set` answers
  with what it read back — the rule's words, the next three slots and the target — a refusal carries the shapes the
  grammar takes and stores nothing, the same rule and target returns the existing schedule rather than a second one, and
  `state` pauses or resumes it in place (`extensions/schedule/test/tools.test.ts`,
  `extensions/schedule/test/contract.test.ts`).

### Changed

- `runtime.compaction.backgroundPercent` sets where background compaction starts as a percent of the context window of
  Main's model, so the setting keeps its meaning when Main moves to a model of another window; `backgroundTokens` still
  names the same start as a token count, and a file that names both is refused rather than letting one win quietly. A
  start that would fall at the first token of every conversation — a token count larger than the window holds before its
  blocking threshold, a percent at or past that threshold — now resolves to the earliest point a compaction still frees
  something, so one stale absolute setting can no longer keep Main compacting from its first tokens onward
  (`harness-policy.test.ts`, `config.test.ts`, `config-schema.test.ts`).
- A schedule stays honest over weeks, not only for its first fire: a slot older than the catch-up window is skipped and
  counted rather than fired, a one-shot that old ends as expired with one word to the person, each schedule's own local
  day has a cap so a ten-minute rhythm cannot spend a day's turns, repeated failures pause the schedule itself until one
  success sets the counter back, and the store keeps its newest fires and prunes ended schedules. A look leaves a
  heartbeat, so a look that stopped reads as `sweep` degraded with the overdue schedules named
  (`extensions/schedule/test/long-run.test.ts`, `extensions/schedule/test/retention.test.ts`).

### Fixed

- A schedule set from a Ticket wakes that Ticket: the hand-over resolves the id a person reads (`T-<number>`) before the
  record lookup, as every other core tool does, so a live fire delivers where it used to end as `unknown_ticket`
  (`packages/core/test/extension-delivery.test.ts`).
- A delivery that landed is no longer reported to its Source as `unavailable` because the passive line to Main could not
  be taken: that failure is reported to the host, so a Source that retries cannot fire the same Trigger twice
  (`packages/core/test/extension-delivery.test.ts`).

## 0.4.2 — 2026-12-13

### Changed

- A progress report is one meaningful report, not a change of step: the findings, decisions, scope changes or
  milestones collected since the last one, sent only when they are worth telling and never as a timer-driven heartbeat.
  Main relays it concisely; `read_tickets` still exposes in-flight model/tool activity, and the Watchdog reads that
  activity instead of treating report silence during a running call as a stall. The `progress` tool and Executor API now
  take one `text` instead of step/detail/blocker/note fields. The console keeps its `진행` badge for stored progress and
  note Reports alike, with the same grouping and folding; questions and outcome reports keep their behaviour
  (`progress.test.ts`, `progress-report.test.ts`, `progress-kind.test.ts`, Watchdog `pure.test.ts`,
  `main-report-groups.e2e.test.ts`).
- A progress or idle Report that changes no question and has no messaging channel to answer in stays in the history and
  usage without waking Main: the console already shows it, so no Main turn is spent relaying it. A Report that asks or
  escalates a question, an interview, and every Report on a Ticket with a channel still reach the Main Session as before,
  and `read_tickets` and the Watchdog read the same activity either way (`report.test.ts`, `inbox.test.ts`,
  `attention-tools.test.ts`).
- Console: a ready Report's header names where its evidence came from (`작업자 제공 · 아래 보고에서 확인`, or `제공되지
  않음`) and says `독립 검증 확인되지 않음`, so a worker's own claim is never read as a check nobody made; Main's relay
  carries the same line (`report.test.ts`, `next-actions.e2e.test.ts`).
- Console: the centre and the right column are now two equal tab areas. Any tab — Main, a Ticket, All, a Report, a
  document, the job list, a new tab — opens, pins, closes and moves between them, an unlimited number of them per side,
  and each area shows the one it has selected. The right area folds itself away when its last tab leaves, and a person who
  opens it by hand gets an empty state with the two ways on from there instead of a Main tab nobody asked for or a piece
  of Main's own sidebar. A new layout is kept under one key, `pivot.tab-layout`; an older visit's tabs, Main's sidebar
  state and its width are migrated once and never written back, and a workspace whose tabs were all closed stays empty on
  reload instead of seeding Main again. Alt+M no longer folds Main: it focuses Main where it is — the centre, the right
  area, or that area opened again — and opens Main in the centre only when it is open nowhere, so repeating it never moves
  a tab. The tab's own menu (and the palette) carries the keyboard path between the areas: 고정, 앞으로/뒤로, 가운데로
  이동/오른쪽으로 이동, 닫기. The phone's right drawer is that same right area, its tabs and all, rather than Main alone
  (`state.test.ts`, `tab-areas.test.ts`, `tab-layout.test.ts`, `tab-bar.test.ts`, `widths.test.ts`, `desktop.e2e.test.ts`,
  `phone.e2e.test.ts`, `tab-pin.e2e.test.ts`, `resize.e2e.test.ts`, `inbox-handling.e2e.test.ts`).
### Fixed

- Console: one Report is named with one word wherever it is read. The Inbox's row for a Report used to say its state twice — once
  as 완료/중간 보고 and once as the state's own English name (`Ready`) — while Main's card and the Report's document said 완료.
  All three now take the word from the same place (`완료 보고` on the surfaces that name a Report, `완료` on its chip), and the
  chip carries `data-report-kind` on each of them (`render.test.ts`, `report-kind.e2e.test.ts`).

### Added

- Report diagrams use `type: "pele"` with Mermaid-syntax source, rendered on demand by Pele with the console's theme,
  a `</>` source toggle and expanded viewer. Stored `structure` graphs and `mermaid` pictures remain readable; new Reports
  no longer offer either kind. Markdown Mermaid fences share the renderer, replacing the Mermaid runtime dependency
  (`report-pele.test.ts`, `structure-source.test.ts`, `report-pele.e2e.test.ts`, `report-picture.e2e.test.ts`). Source-checkout
  upgrades must restart the supervisor before publishing the new four-file console; an old publisher's staged build
  stops with restart instructions rather than losing the diagram bundle (`console-assets.test.ts`).
- Console: a paste too long for the composer's field — a log, a stack trace, a whole file — waits beside it as a chip
  (`붙여넣은 텍스트 · 1,800자`) instead of filling the field, and is sent after what the person wrote, so Main still reads the
  whole thing. `텍스트로 붙여넣기` puts it back into the field to be edited there, and next to it a control drops it; a short
  paste is the field's own, as it always was (`pastes.test.ts`, `composer-pastes.e2e.test.ts`).

- Console: a picture pasted into a composer becomes a label in the message where the person was writing (`[Image #1]`), with
  the picture waiting beside the field as a tile and a control to take it back out. The message carries the pictures as
  bytes — up to four in one message, numbered on rather than renumbered when one is removed — and the labels travel in the
  text, so what Main reads is what the person wrote. A composer that writes to a Ticket's Executor says pictures go to Main,
  whose route takes them; nothing is dropped in silence (`attachments.test.ts`, `composer-images.e2e.test.ts`).

- Console: a folded run's line says what the turn did, not only how many steps it took. It carries the files the run edited
  (`파일 2개 편집`, each file once however many edits went into it, and never an edit that failed), the shell commands it ran
  (`명령 3개`) and, once the run has finished, what it took from its first step to its last (`소요 3분 12초`). A narrow screen
  shrinks the line and the whole of it is on the button. The answer stays its own row outside the fold, which a test now
  states (`fold.test.ts`, `render.test.ts`, `time.test.ts`).

- Console: a phone's drawer and the shortcuts sheet take a place in the page's history, so Back closes them and leaves the
  view behind them where it was instead of leaving that view. Both also close on a downward pull at a grip: past 30% of
  the surface's height, or a flick faster than a scroll. Neither costs a Back of its own: the entry goes away when the
  page closes the surface itself, a view opened from the drawer takes that entry over, and a reload steps out of the one
  it landed on. The sheet is a bottom sheet on a phone now, and it focuses itself rather than the search field, which
  would bring the keyboard up over it; on a desktop it keeps the centred dialog and no grip, and Back closes it there too
  (`overlay-history.test.ts`, `dismiss.test.ts`, `overlay-dismiss.e2e.test.ts`).

- A Ticket can carry one check command (`create_ticket`'s `doneWhen`, such as `pnpm run check:static`). Pivot runs it in
the Ticket's own directory before it records a `ready` Report: a passing run attaches its measured result to that
Report's evidence, and a failing one refuses the Report and hands the end of the command's output back to the session,
at most five times, after which the next ready Report is accepted with the failure attached. The gate never keeps a
Ticket open and never blocks a person, and a Ticket without `doneWhen` behaves exactly as before
(`done-check.test.ts` in `packages/core` and `packages/host`, #542).
- The host's `/api/say` accepts up to four images, including image-only messages. Uploads are sniffed from bytes,
  decoded and prepared once before Main receives them, with a 1568 px maximum edge, 200 px minimum short edge and
  1 MB base64 target. SVG, damaged or oversized uploads and image input when processing is disabled are refused
  before anything is stored (`prepare-image.test.ts`, `server-images.test.ts`).
- Console: the new tab shows the next decision and result with enough to act on them before opening anything — the
  question's own words clamped to three lines, the Ticket, and where the row goes, then the newest result's summary the
  same way — instead of three buttons that name neither. At 320 px the clamped question still leaves the row below
  reachable, and opening it shows the whole text (`next-actions.e2e.test.ts`, `desktop.e2e.test.ts`).
- A Report's `file` picture accepts `kind: "video"`: play and seek an `.mp4` or `.webm` of up to 4 MiB from the Ticket's
  working folder, with controls and no autoplay. The host refuses mismatched containers and unsupported video formats;
  a clip the browser cannot play shows an error in its own card. Like image pictures, clips last only as long as the
  working folder, not permanently with the Report (`report-picture.test.ts`, `server-file.test.ts`,
  `report-video.e2e.test.ts`).

### Fixed

- A Report's diagram is now checked where the Report is written: a `pele` source, or a closed `mermaid` fence in its
  prose, that the console's renderer cannot parse (an unquoted `(` in an edge label, or text that names no diagram
  type) is refused with the line and the fix, in a picture, an option preview and the prose alike, instead of being
  accepted and reaching a person as its own text under `다이어그램을 그릴 수 없어 원문을 보여줍니다.` Reports already stored with
  such a source keep it, and the console still draws every diagram it can (`report-pele.test.ts`, `report.test.ts`).

- Retrying an image message the host already accepted with the same id answers `duplicate`, as a text message retry
  does, instead of `invalid_input`: the images were prepared again before the core's duplicate check, so a limit or
  image setting tightened in between refused a message that was already stored (`server-images.test.ts`, #530).
- Console: a reconnect that finds more history than it reads back keeps Load older for the missing middle, even when an
  older page asked for before the drop lands afterwards. The late page no longer moves that cursor below the gap, nor
  calls the conversation whole, so the entries no read reached stay reachable (`connection.test.ts`, #523).
- Console: on a phone, reopening a Report that lives in the right area shows it instead of leaving it shut behind the
  centre: that drawer opens on the Report a person asked for, and it keeps the one tab it already had
  (`phone.e2e.test.ts`, #562).

- Console: the close shortcut follows keyboard focus between the desktop's two tab areas: Tab to the right area's
  selected tab and `Ctrl+W` closes that area's tab, where it used to close the tab of the area the mouse last entered. A
  close that starts outside both areas still uses the last area entered, and focus that only comes back — the window
  regaining focus, a palette handing focus back to the control that opened it — changes nothing. As on a click, the area
  a person is in also tells the URL, the title and the palette's "current area", so moving focus across the boundary adds
  a browser history entry (`desktop.e2e.test.ts`).
- Console: a Report a person asks to see in Main (`Main 대화로`, an Inbox row from before the count) comes into view again,
  and its folded group opens to show it. A transcript shorter than its column has nothing to scroll, and the place pass
  waited for room to scroll in before looking for the card, so the focus was dropped for good on exactly the short
  conversations where a person most needs to see what arrived (`inbox-reports.e2e.test.ts`).

- Console: opening a waiting question from a new tab now takes you to the same answer form as the Inbox, even for plain questions, and the Inbox and the new tab route a question through one function (`report-answer.e2e.test.ts`, `next-actions.e2e.test.ts`).

- Console: Models settings now offer an Executor thinking-level selector, showing the inherited shared default and any
  built-in override. Level-only saves preserve newer model choices and refuse concurrent file edits
  (`models-panel.test.ts`, `server-request.test.ts`, `models.e2e.test.ts`, #521).
- The sidebar's split divider no longer takes a press meant for the rail under it. The 24 px grab band still lies over
  the panes' facing edges, but the rail's own controls outrank it, so pressing the top edge of a lower pane's tab button
  or its layout menu acts on that control instead of starting a resize, and the line still drags from everywhere else on
  the band (`left-layout.e2e.test.ts`, #486).
- Console: a Report's file document carries the policy that confines it at the front of the document, right after its
  doctype, so a document that opens with a `<header>` or a comment that spells `<head>` no longer pushes the policy into a
  place the browser ignores and can load what it likes; the frame keeps its empty sandbox, so the document still runs no
  script (`picture.test.ts`, `report-picture.e2e.test.ts`, #421).
- Console: a reconnect after a disconnect longer than one history page fills the entries it missed instead of leaving a
  permanent gap between the cached rows and the newest ones; when more than 25 pages are missing, `Load older` walks into
  the gap rather than past it (`state.test.ts`, #511).
- Console: a choice staged on an Interview that a newer Report republished is no longer sent with the old label. The
  staged choice carries the Report it was made on, the card draws it as unchosen when another version asks the question,
  and the composer waits for a choice from the version on screen, so what the Executor receives is what the person read
  (`state.test.ts`, #509).
- Console: a Models or Extensions panel save made from a read an external editor overtook is refused with
  `changed before saving` instead of publishing its snapshot over the editor's setting; the panel re-reads, so retrying the
  save keeps both changes (`models-panel.test.ts`, `entries-panel.test.ts`, #505).
- A compaction summary or `/clear` header that cannot fit its budget gives up whole Ticket blocks, oldest first, instead
  of being cut at a character offset: it ends on a complete line, keeps the note that sends Main to `read_tickets`, and the
  `open-overflow` line counts the Tickets it left out, so Main never starts from a silent half-snapshot
  (`compaction-summary.test.ts`, #507).
- `pivot usage` no longer counts a refused `create_ticket` as Main's answer: the message stays unanswered until a Ticket
  is actually made (or a reply reaches the person), and the credited time is when that happened, so a retried call cannot
  flatter the first-answer latency (`usage.test.ts`, #512).
- Console: the Models panel's Main thinking-level picker sends only the level, so a tab still drawing an older model can no
  longer write that model back over one saved from another tab (`models-panel.test.ts`, #506).
- A retry that names another Executor while a retry on the first one is still running is refused instead of answering
  `retried` with that Assignment's number, so a caller can no longer believe it switched Executors when nothing moved;
  repeating the same call stays idempotent (`executor-per-ticket.test.ts`, #510).
- `pivot status` says the tailnet is off when the same settings file disables the HTTP server, instead of `tailnet: on`
  beside `server: off` and a pointer to a supervisor log for a publisher that never started; the line still separates
  what the file asks for (`server.tailscale.enabled is true`) from what runs (`server.enabled is false`, so nothing is
  published) (`status.test.ts`, #508).
- An Inbox mark survives its own no-op. A write that changed nothing answers the mark the Ticket already had instead of
  an empty one, so opening an already-read Report again no longer makes it unread and its handled and aside flags stay;
  and each Ticket's answer is now ordered by that Ticket's own stamp, so two Tickets marked one after the other both
  show however their answers arrive, and a 확인함 that fails no longer puts its captured mark back over a newer answer
  (`server-http.test.ts`, `state.test.ts`, #493).
- A Ticket's Reports, questions and progress notes are written in the language the person wrote the request in, read off
  their own message rather than the brief Main writes: a Korean request answered in English now comes back in Korean. Code,
  identifiers, commands, paths and quoted output stay as they are (`report-language.test.ts`).
- Console: a Report's structure graph sits centred in its card instead of at the card's left edge with an empty band
  beside it, so a wide screen no longer reads as a left-aligned drawing, and the loop an edge draws back to its own node
  meets that node a pixel higher, on its vertical middle like every other arrow. A box's label and the arrows meeting it
  already shared one point; the card and the loop were what was off. The drawing keeps its own width, so a phone card
  draws it exactly as before (`picture.test.ts`, `report-picture.e2e.test.ts`).
- E no longer waits for the Inbox write to answer before it looks done. The Report leaves the list, its tab closes and
  Main comes forward on the key press, and the write follows; a write that fails puts the mark back and says why in the
  status line. The write also asks for the one mark it left instead of the whole Inbox (462–475 KB with today's marks),
  which an older host ignores and answers as before. Measured on the console harness at 1440 px with the same fixture,
  median keypress to visible result falls from 205.6 ms (p95 468 ms, 19 samples, every one waiting for the write) to
  16 ms (p95 187 ms, 5 samples that held clean on a loaded machine, none of them waiting for the write)
  (`state.test.ts`, `inbox.test.ts`, `inbox-handling.e2e.test.ts`).
- On the phone, E and `]` work with the Inbox drawer open. The drawer is a view of the workspace rather than a dialog
  over it, so what a person does to what it lists is admitted there while a field in the drawer keeps its own keys;
  Escape still closes it (`shortcuts.test.ts`, `inbox-handling.e2e.test.ts`).
- Console: the conversation's working line is the only thing that says a session is busy. A tab, a Ticket row and the sidebar's Main row keep their title and its state dot, and no longer carry a spinning marker beside them, and the tab strip stops subscribing to each open session's activity (`working.e2e.test.ts`).
- Console: the composer's Send button keeps its arrow still while the message is out, for Main and for a Ticket's Executor alike. It dims through `disabled` and says it is busy with `aria-busy`, the field stays read-only, and a second Enter sends nothing; only the conversation's own working line turns now (`working.e2e.test.ts`).
### Added

- Images on a Ticket's opening Trigger now accompany its first Executor Assignment automatically, and image follow-ups
  reach both running and resumed Tickets; retry recovers an image Resume that never reached the Executor. Ticket state
  keeps refs, not image bytes; missing attachments leave an explicit
  text-only note, and narrower Executor image limits re-fit the handoff without replacing the stored original
  (`image-handoff.test.ts`, `builtin-deliver.test.ts`).
- `reportLanguage` in the settings file names the language every Report, question and progress note is written in, as a tag
  such as `ko`; without it each Ticket reads the language off the message that opened it (`config.test.ts`,
  `report-language.test.ts`).
- Main can read back one entry of its own conversation by id. A reply can name the entry it points at, and the trigger
  card then carries that id on its `in reply to:` line; the new `read_entry` tool returns that entry as the console draws
  it: what kind it is, when, and the whole text, with an optional `around` for the entries beside it. Compaction and
  `/clear` never rewrite the transcript, so the message a person points at reads whole after both, and an id from a
  Ticket's Executor conversation, or one nothing wrote, is refused. The reply target gains an optional `entryId` beside
  `messageId`; nothing sends one yet, and the console's own reply UI is the first that will
  (`read-entry.test.ts`, `reply-target.test.ts`, `prompt-files.test.ts`).
- Main draws one Ticket's consecutive Reports as one card instead of a line per Report: a single monospace head naming the Ticket in its own accent, its title, the state its run last reached, and how many Reports it holds, shut by default and opened to the Reports themselves in order, each with the body its document draws and a link to it. Only consecutive Reports of the same Ticket meet (`A A A` is one card, `A B A` is three, the later `A` marked `계속`); any other entry, and a ready, failed or dropped Report, ends the run, and no time window is used. A question the run asked is drawn under the head whether or not the card is open, in amber while the Ticket still lists it open and as `답함` after, including a question a Report asked before Interviews existed (that one comes from the Ticket's own record of it). A Report's state is named in the console's language there and in its own document: `진행`, `완료`, `승인 대기`, `확인 필요`, `대기`, `실패`, `중단`, `오류`. A person's turns and Main's now open with a speaker mark and name in their own colour. An older Report, one naming no Ticket, and a Ticket's own session or the All view keep the rows they had, and a stored `note` is now served so a news Report is not mistaken for ordinary progress (`report-entry.test.ts`, `fold.test.ts`, `render.test.ts`, `inbox-reports.e2e.test.ts`, `report-answer.e2e.test.ts`, `main-report-groups.e2e.test.ts`).
- A final Report tells verification apart from checks. Tests, lint and the CI result are one `checks:` line in the summary, with the CI link when one exists, and the verification section holds evidence from the real surface instead: before/after screenshots at 1440 px and 390 px wide, in both appearances when the colours changed, from the running product rather than fixtures, a GIF or a video's path for anything interactive, the bug on the real surface before a fix and its absence after, a real end-to-end run for prompt, tool or routing behaviour, the actual attack input shown blocked, before/after numbers with their method, or a command with its real output. A Report that used no real surface says so rather than presenting tests as verification, and verification targets a non-production environment unless the brief authorizes the target. A Report that lists pull requests says what each one contains, with its number and title as a link and one or two lines on the user-visible effect or the fix, before any CI or merge state, because a list of numbers, SHAs and check counts leaves a person unable to tell what they are approving. The rule is Pivot's own, in the `report-templates` skill and the `report` and self-check wording, so it holds whatever a user's own `AGENTS.md` says (`report-templates.test.ts`, `prompt-files.test.ts`, `builtin-executor.test.ts`).
- Main names every Report it draws by its kind, so a run of reports is read without opening one: the card's head line leads with the kind, before the Ticket's alias and then its short title, and each Report inside the card carries the same badge. The kinds are `진행`, `소식` (a note), `질문` (a Report whose question the Ticket still lists open), `완료`, `승인 대기`, `확인 필요`, `대기`, `실패`, `중단` and `오류`, and a note or a question stands in the place the state word had, because it is what that state could not say. Each kind has its colour: a run in flight in Main's own blue, a note in the console's violet, a question, an approval and something to check in the amber of a wait, a finish green, a failure red, an idle run grey and a cancelled one in the strongest neutral. The word carries the kind and the colour only repeats it, so a person who cannot tell the colours apart loses nothing, and the contrast of every badge is measured in both appearances by the look test (`render.test.ts`, `main-report-groups.e2e.test.ts`).
- A change that touches only documents now runs a check. `docs.yml` runs on exactly the set `check.yml` ignores (`docs/**`, `**/*.md`, `.github/ISSUE_TEMPLATE/**`), with no install, and runs the checks that read prose: the new `pnpm run check:docs` (`scripts/check-doc-guards.ts`, also part of `check:static`), `check:stale-paths` and `check:internal-config`. The new guard refuses a tracked plan, archive or capture path, and a markdown file under `docs/` whose path `DOC_ALLOW` does not name, and holds `AGENTS.md`, `REVIEW.md` and `CODING_STANDARD.md` to the budget in `scripts/instructions.baseline.json`: growth fails until the same pull request raises the number, and so does a file that shrank without its budget following it down. `AGENTS.md` went 4,194 B to 8,693 B with nothing to stop it, its "Rules no check enforces" list from 6 bullets to 8 (`check-doc-guards.test.ts`).
- Where a rule for Pivot belongs is now checked, not only remembered. A deployment's `bot/AGENTS.md` and `agent/AGENTS.md` are the person's own customization of their instance, so Pivot's behaviour — the report contract, the routing rules, safety, the rules each tool follows — stays in `packages/core/prompts/**`, the tool descriptions built from it and the bundled skills, where every deployment reads it. `packages/core/test/product-rules.test.ts` fails when one of those rules moves into an instance file, and the doc guard refuses an instance prompt template that carries a Pivot rule instead of its canary, which a fixture-only change now runs (`docs/environments.md` says where the line is).

## 0.4.1 — 2026-12-11

### Fixed

- Console: a structure picture whose graph has a cycle draws every node instead of failing to render, because the layout no longer reads an empty level as a row (`picture.test.ts`, #480).
- Console: an installed release says `릴리스 · 확인 안 함` in the update chip, instead of `최신` for a comparison release mode never makes (`update.test.ts`, #409).
- Console: an Inbox answer that arrives after a newer one no longer puts handled Reports back into the waiting list or drops the read marks, since the snapshot the host stamped later is the one kept (`state.test.ts`, #405).
- Console: in the All view an interleaved tool result stays with its own Ticket's call, and one Ticket's call can no longer be closed by another's result (`render.test.ts`, #396).
- Console: the page answers its shortcut keys from the first frame it draws, so a key pressed the moment the shell appears is not lost (`mounted.e2e.test.ts`, #463).
- A command's timeout keeps its cleanup alive until the whole process group is gone, so a descendant that ignored the deadline's SIGTERM is still killed before the collector exits (`shell-runner.test.ts`, #336).
- The console's sidebar split divider is one hairline instead of a band with a rule at each end: it takes a single pixel of the sidebar's height, and its full-size grab area lies invisibly over the panes' facing edges. Drag, double-click, keyboard and aria values are unchanged, and hovering or focusing only strengthens that line (`left-layout.e2e.test.ts`).

- Console letter and digit shortcuts now accept their physical key with Korean input selected, while still accepting the Latin letter on layouts such as Dvorak. Editing scopes, composition and modifier guards are unchanged; help keeps Latin labels (`layout-shortcuts.test.ts`, `shortcuts.test.ts`, `inbox-handling.e2e.test.ts`).

### Added

- Main's replies and relays, and every word an Executor sends through a Report, are written in the language the person wrote in. Main's language rule now names the relays it covers (a report's result, a note, a progress line, a question) and the Executor's prompt gains the same rule for a Report's text, its questions and its progress notes. Code, identifiers, commands, paths and quoted text stay as they are (`prompt-files.test.ts`).

- A person can start Main's session over with `/clear` in Main's composer (or a Thread, or `POST /api/clear`), instead of
  compaction summaries of summaries piling up. The next request carries the system prompt and the ticket-state snapshot
  and nothing else; Tickets, Reports, Threads, the Inbox, open questions and the whole transcript stay, and the console
  draws a `세션 초기화` divider where the session started over. A message already waiting in Main's queue lands after the
  reset and is answered there, and a run in flight is never cut mid-request: the reset is placed at that run's next
  boundary, which leaves the answer it was writing unfinished. Only a person can do it (`packages/core/test/clear.test.ts`, `packages/host/test/server-request.test.ts`,
  `packages/host/test/server-http.test.ts`, `commands.test.ts`, `state.test.ts`, `render.test.ts`, `slash.e2e.test.ts`).
- A new Report carries an ordered `body`: Markdown prose, pictures, changes, commands and display-only choices in the order the Executor wrote them, with as many pictures as the claims need. The fixed section order and the one-picture limit now belong to the older `parts` form, which still renders, and stored Reports read unchanged without a migration. A `structure` picture is a graph of `nodes` and labelled `edges` that the console lays out as boxes joined by arrows, readable at phone width; the old columns-only form is refused for new Reports and still renders in stored ones (`report-body.test.ts`, `report-picture.test.ts`, `report-templates.test.ts`, console `picture.test.ts` and `report-surface.test.ts`). The `report-templates` skill now teaches graph versus sequence, interleaving prose with pictures, Markdown tables and no option previews.
- A push no longer runs the unit tests the branch reaches. The pre-push hook runs the static checks and nothing else, in no slot, and those tests run in GitHub CI on the pull request's exact head (two unit shards, four e2e shards, over the same `scripts/affected.ts` selection the local run made), which is what a pull request's green result now means. A session's push used to wait in the machine's one test slot for a selection CI runs on its own machines. The full `pnpm run check` on `dev` and the release SIGKILL set are unchanged (`pre-push.test.ts`).
- A push no longer runs the unit tests the branch reaches. The pre-push hook runs the static checks and nothing else, in no slot, and those tests run in GitHub CI on the pull request's head merged with its base (two unit shards, four e2e shards, over the same `scripts/affected.ts` selection the local run made), which is what a pull request's green result now means. A session's push used to wait in the machine's one test slot for a selection CI runs on its own machines. The full `pnpm run check` on `dev` and the release SIGKILL set are unchanged (`pre-push.test.ts`).

- Final Reports now have code, research, prototype, plan and ops templates in a bundled `report-templates` skill, discovered through the default skills entry and read only before the final Report. Each maps a short conclusion to design, changes, verification and remaining work; ordinary tables use short Markdown cells without consuming the picture slot, numeric comparisons prefer charts, and diagrams use structured objects rather than inline Markdown documents (`prompt-files.test.ts`, core and agent-skills `report-templates.test.ts`; Ticket-folder discovery/read test and local console examples at desktop and phone widths). Options in questions, Interviews and follow-ups use labels, one-line results and recommendations without preview cards. This is guidance, not a runtime format restriction.

- Reports write tables as Markdown in text or how; table pictures, including option previews, are refused with guidance. Markdown tables keep safe clickable links and legible cell widths with horizontal scrolling on narrow screens. Stored table pictures still render with safe links and narrow-screen row cards; chart data tables keep their existing view (`report-table-policy.test.ts`, `report-tables.e2e.test.ts`, `picture.test.ts`).
- Markdown file pictures are compact document cards that open their own console document tab instead of embedding the attachment in the Report (`document.test.ts`, `report-picture.e2e.test.ts`).
- Console conversations show immediate send feedback, a working spinner for model and tool activity, and an inline error if delivery fails. Session tabs and sidebar rows carry the same busy marker; reduced-motion uses a static ring (`state.test.ts`, `working.e2e.test.ts`, `entries.test.ts`).

- Report guidance now asks Executors to mix short summaries with A2UI parts for design, file changes, verification and one supporting picture, rather than long Markdown tables. Follow-up previews are not extra body pictures (`prompt-files.test.ts`; local console fixture).

- Main can read earlier Discord discussion before opening a Ticket, including messages that did not mention Pivot. Each Discord entry supplies its own `discord_read_history_<entry>` tool for its watched channels and their threads, so multiple entries compose without name collisions. Results are chronological and include a cursor for older pages (`extensions/messenger/test/history.test.ts`, `packages/host/test/agent-entries.test.ts`). Live handoff behaviour is untested.
- Press E outside text fields to confirm the focused Inbox result Report or the open result Report, using the same action and feedback as 확인함. Questions, handled Reports, composition and modified keys are ignored; the shortcut sheet lists E (`shortcuts.test.ts`, `report-shortcut.test.ts`, `inbox-handling.e2e.test.ts`).
- Press E outside text fields to confirm the focused Inbox result Report or the open result Report, using the same action and feedback as 확인함. Questions, handled Reports, composition and Ctrl/Cmd/Alt combinations are ignored; the shortcut sheet lists E (`shortcuts.test.ts`, `report-shortcut.test.ts`, `inbox-handling.e2e.test.ts`).
- Console centre tabs can be pinned from their pin control or the command palette. Pins stay first and survive reloads, including linked Main tabs; automatic progress cleanup and 확인함 preserve them. The close button explicitly closes a pin; Ctrl+W/Delete leave it open. Phone shows the same pin control (`state.test.ts`, `tab-pin.e2e.test.ts`).
- An Executor can have a thinking level of its own, and a person can request one for a single Ticket. `models.executor.thinkingLevel` replaces the shared `models.thinkingLevel` for every Executor's Tickets, is applied without a restart, and `check-config` prints the level each role runs at and refuses a value outside Pi's set. A file that names none behaves exactly as before. On a person's explicit request Main passes `thinkingLevel` to `create_ticket`; Pivot refuses an unknown level, or a level for an Executor that manages its own session, before opening a thread, keeps it on resume and retry, and shows it in Ticket detail, candidate cards, status output, the compaction snapshot and the console's active Ticket head (`ticket-thinking.test.ts`, `models-panel.test.ts`, `reload.test.ts`, `check-config.test.ts`, `ticket-stop.e2e.test.ts`).
- A person can request a model for one Ticket. Main passes its provider and model id at creation; Pivot refuses unknown or unauthenticated choices before opening a thread and keeps an accepted choice on resume. Ticket detail, candidate cards, status output, compaction snapshots and the console's active Ticket head show the override. Creation and retry refuse an Executor that cannot apply the requested model. With no request, the configured Executor model is unchanged (`ticket-model.test.ts`).

- Console: drag Inbox or Tickets into the lower sidebar to show both in resizable stacked panes, or back onto the top tab strip to merge. The sidebar layout menu offers the same actions by keyboard; mode, order and divider position survive reloads. Phone drawers remain tabbed (`left-layout.e2e.test.ts`, `state.test.ts`).
- A Report's Interview draws its questions, every option with its predicted result and the recommendation mark.
  Choices and comments are answered through the normal Ticket or Report composer, not a separate form submit.
  The answer route hands them to the Ticket's Executor and closes them in the delivery's commit; a question answered
  on another card reads answered, and questions still open remain answerable. A failed or lost response keeps the
  choice and retries the same request id, which the core records once. A surface outside the interview catalog drops
  the whole card with the existing note (`interview.test.ts`, `interview.e2e.test.ts`, `interview-surface.test.ts`,
  `server-request.test.ts`, `server-http.test.ts`, `report-answer.e2e.test.ts`, #441).

- The console's desktop columns can be resized: drag the left sidebar's or Main's boundary, move
  it 24 px at a time with ← →, or double-click for the default width. Each width is kept between visits, a drag stops at
  the pane's minimum and folds it 40 px past, and no drag squeezes the body below its 330 px to read and write in. The
  left sidebar and Main run the body's full height beside the centre column
  (`resize.e2e.test.ts`, `widths.test.ts`, `state.test.ts`).
- A Report can carry structured `parts` (how, changed, picture, commands, next choices, differences) and the core lowers
  them, with the summary and evidence, into one stored A2UI surface. The console draws the parts in a fixed order; a
  surface outside its catalog falls back to the whole summary and evidence. An older `picture` is lowered on read, so
  existing Reports keep drawing (`report-surface.test.ts`, `surface.test.ts`, `report-surface.e2e.test.ts`).
- A Report can carry an `interview`: up to eight questions, each free text or a choice of 2–5 options. The core opens
  every question as a Ticket attention item and lowers the questions into their own stored Interview surface
  (`interview-surface.test.ts`).
- The console's Inbox groups every active question and the latest unhandled final Report under its Ticket.
  Interim Report bodies stay in Main. A fresh Report has an unread mark and its state; opening it
  reads the exact accepted Report into its own document tab and marks it read only once it is drawn. The stored
  marks survive reloads, and a newer Report is fresh again. Ticket summaries and Main entries carry the Report's
  accept time and place in its Ticket's report count so a card is matched to the Report it names
  (`read-tickets.test.ts`, `entries.test.ts`, `inbox.test.ts`, `state.test.ts`, `inbox-reports.e2e.test.ts`).
- The Inbox's handled Reports are kept under the folded **처리됨** band, without undo. Questions can be put away under
  **나중에** still unanswered. Marks live in the core (`pivot.inbox-marks`), not the browser, so the phone and desktop
  read one list. Reading a Report is quiet; handling a result explicitly or replying to Main tells Main and, while
  its period is open, the Ticket's Executor. The upgrade marks Reports already waiting handled once as bulk
  (`inbox.test.ts`, `state.test.ts`, `server-http.test.ts`, `inbox-handling.e2e.test.ts`). The older folded
  **읽은 보고** list and `pivot.inbox.read` are gone.
- A Report carries one picture beside its summary and the console draws it: a sequence diagram, boxes in columns, a
  table, a bar, line or scatter chart with a table view of its values, or a Mermaid diagram in strict mode. The kinds
  are data (the core refuses an unknown kind, a malformed chart or table, and a file path outside the Ticket's working
  folder), and a picture with no drawing keeps its text form. A `file` picture previews an HTML report in a frame with
  no script permission, an image, or Markdown read through a new read-only route confined to the Ticket's working folder
  (`#226`, `#180`'s file half). Report pictures (`report-picture.test.ts`, `picture.test.ts`, `render.test.ts`,
  `server-file.test.ts`, `report-picture.e2e.test.ts`).
- A wide Markdown table now says it scrolls: when the rows are wider than the box, a hint under the table appears, and it
  appears while an answer streams too (`#378`; `report-picture.e2e.test.ts`).
- The console's command palette has a **새 Workspace…** row; it opens a new-Workspace dialog with a name, five layout
  compositions, a live preview and a disabled **만들기** that says making one is not implemented. It is a stub: no
  Workspace is stored or compiled (`desktop.e2e.test.ts`).
- The answer being written travels as block events (`block.open`, `block.delta`, `block.close`, `generation.end`)
  instead of repeated snapshots when the page asks for them (`blocks=1`): a reconnecting page receives the blocks still
  open, once, and never a closed block twice. pi, Claude Code and Codex output map onto the same sequence. The page
  draws each text block on its own, so a settled block keeps its element tree and only the open one is drawn again;
  the open block also draws the markers it has not closed yet as what they will become (`block-stream.test.ts`,
  `block-adapters.test.ts`, `stream-blocks.test.ts`, `render.test.ts`, `stream.e2e.test.ts`).
- An answer appears in the console while Main or an Executor writes it: the follow stream carries the in-flight text as
  blocks, a provisional assistant row grows under the transcript, and the committed entry replaces it without a
  duplicate. The console's Markdown is now drawn from marked's tokens as React elements (GFM tables, nested lists,
  task lists and CJK bold; raw HTML stays text and supported Markdown images render inline), with closed code blocks highlighted and a wide
  table scrolling sideways at phone width. `#284`, `#285` (`stream.e2e.test.ts`, `markdown.test.ts`,
  `partial-answer.test.ts`, `entries.test.ts`).
- An answer still being written draws the markers it has not closed yet as what they will become: `**bold` is bold,
  `*italic*` is italic, `~~gone` struck, a backtick code span is code, and a fence is the code block it is becoming, so
  no marker flashes on screen and then turns into formatting. A fence inside a quote or a list is recognized as a fence,
  so its markers never enter the code a person copies, code text shaped like a list item and a fence stays code, a
  literal marker inside an inline code span adds no closer, and a closing run that ends a nesting
  (`**outer *inner***`) closes all of it. A committed answer, and a block that has already closed while a later one
  grows, keeps a marker that never closed as text (`markdown.test.ts`, `render.test.ts`, `stream.e2e.test.ts`).
- The Main Session decides how a request splits before it hands anything over. Four lines after Main's existing
  "several separate pieces" sentence say what it left out: a deliverable is one mergeable change and one pull request,
  two deliverables are independent only when neither needs the other's result and they share no file, a chain or a
  stack of branches merged bottom-up is one Ticket, and a dependent waits for its prerequisite to **merge** rather than
  for a `ready` report. Nothing in Pivot watches for a merge, so the rule also says what ends the wait: a `ready` report
  tells the person the branch is ready and what it unblocks, and the dependent is opened once a person says the merge is
  done. A request too large, or one whose deliverables cannot be named, becomes one plan Ticket whose only deliverable
  is a table of step, branch, scope, depends on and done when, which Main dispatches from. `create_ticket`'s description
  carries the same ceiling, and an Executor's prompt says what a plan brief's report is
  (`prompt-files.test.ts`, `main-decomposition.test.ts`).
- The routing eval can score a request whose right answer is several Tickets. A scene declares how many
  `create_ticket` calls the correct answer makes, and how many of those open a plan Ticket, and `duplicate` goes back to
  meaning the same decision made twice (the same Ticket delivered to twice, or two delivery targets for one message)
  rather than more than one action, so a scene that expects a split is no longer failed for splitting. A scene that
  accepts `reply` as well as `create` holds its creates to at most one, since a reply-only answer is right there but
  three creates are not. These scenes guard the harness's scoring, not Main's behaviour: a real-model run is still not
  wired (`packages/e2e/eval/routing/{scenes,classify,score,run}.ts`).
- `pnpm run check` and the other test scripts (`check:dev`, `check:changed`, `test`, `test:unit`, `test:e2e`) wait
  for one slot per machine instead of running alongside another session's check, and print who holds it and for how
  long. The slot is a port on 127.0.0.1 that the kernel frees when its holder exits, so two runs can no longer overlap
  while a dead holder's lock is recovered (#319). `PIVOT_CHECK_LOCK=off` skips it (`machine-slot.test.ts`).
- The bash tool puts a test run that Main or an Executor starts (`pnpm test`, `pnpm run test*` or `check*`, npm equivalents, `node --test`,
  `tsx --test`, `vitest`, `jest`, `mocha`) in the same slot, so two Tickets' test runs no longer run at once; other
  commands do not wait (`shell-runner.test.ts`).
- A run that holds the machine's test slot for more than an hour (`PIVOT_CHECK_LOCK_MAX_SECONDS`) is stopped with
  everything it started, so other sessions' checks no longer wait behind a test that never ends (`machine-slot.test.ts`).
- The repo's test scripts run `node --test` with `--test-concurrency=4` (`PIVOT_TEST_CONCURRENCY`) instead of one file
  per core but one, a 5-minute default per test (`PIVOT_TEST_TIMEOUT_MS`; a test's own `timeout` wins), which cancels a
  test that never ends, and `--test-force-exit`, which ends a file whose finished tests left a handle open instead of
  letting that process keep the slot. A run that passes one of these flags keeps its own (`affected.test.ts`).
- The bash tool's guidance tells Main and Executors to search text with `rg` and code structure with `ast-grep`, not
  `grep -r` or `find` over a large tree (`prompt-files.test.ts`).
- The pre-commit hook no longer repeats `check:changed` when the last passing run in that worktree already checked
  exactly what is being committed (`scripts/checked-tree.test.ts`).
- `create_ticket` takes a `workspace`: the git repository the work is in, which Main names from the person's request.
  The Ticket gets its own worktree of it under its directory, on a new branch (`pivot/<display id>`, or one the person
  names). The branch starts from the remote's default branch, fetched first, and tracks nothing. The Executor starts
  there with the repository's `AGENTS.md` files in its prompt, found the way a coding agent finds them at start. The
  repository's own checkout is never switched. A fetch or worktree that fails leaves the Executor in the Ticket's
  directory, told why, and the next message to the Ticket tries again and moves the conversation into the worktree,
  whether that message resumes the Ticket or reaches the period a blocked Report kept open. A path outside a git
  repository is refused when the Ticket is created
  (`packages/core/test/ticket-workspace.test.ts`, `packages/host/test/workspace.test.ts`).
- The supervisor rotates its log files: at start and hourly, `pivot.out.log` or `pivot.err.log` past `logs.maxBytes`
  (default 10 MiB) is copied to `<name>.1` (older copies shift, `logs.keep` of them are kept, default 5) and emptied
  in place, so launchd keeps writing to the same file. A supervisor started by hand should append its output (`>>`)
  (`log-rotate.test.ts`, `config.test.ts`).
- `pnpm run dev-flow --limit N` reports the development flow from GitHub, read-only: per pull request how long it
  was open, how long its CI took, reruns, failed runs and runs that failed within 10 s (for example on a billing stop), and
  the independent review's findings from the body's `Review findings: high N, medium N, low N` line. A run counts for the
  PR GitHub links it to, or the one PR whose head repository, branch and open window it fits; any other is reported as
  unattributed (`scripts/dev-flow.test.ts`).
- `extensions.skills.settings.include` takes `"*"` to offer a whole shared skills folder without listing each name. The
  list costs one prompt line per skill on every request of each role that gets it. It leaves out a skill marked
  `disable-model-invocation: true` (one written for a person to type) unless `include` names it too; an explicit list
  without `"*"` behaves as before. The skills loader also follows a skill folder that is a symbolic link and reads a
  YAML block description (`>`, `>-`, `|`) instead of showing the marker (`extensions/agent-skills/test/skills.test.ts`).
- `pnpm --filter @pivot/host run usage [--days N]` (default 7, `0` for everything kept) prints, read-only from snapshots:
  each Ticket's wall time, runs, time to its first Report and first ready, model turns, tool calls and errors, cost,
  blocked Reports, time it waited on a person and the skills its Executor read; spend per day for Main and the
  Executors; per role and model the call duration, time to first chunk, tokens per second, prompt size and cost per
  call; cold-cache rewrites and their cost by idle gap; a person's wait for Main's first answer; and tool error rates
  (`packages/core/test/usage.test.ts`, `packages/host/test/usage.test.ts`).
- Every compaction is reported as it starts, not only one a person asked for: Durable's own compactions at the
  threshold or on a context overflow, in Main or an Executor, now print `pivot: compaction started conversation=…
  reason=… entries=…` and count in `pivot.events` (`compaction-notice.test.ts`).
- Lifecycle events are counted in telemetry, not only printed: every `pivot:` event line (Trigger received, disposition,
  Ticket opened and finished, Receipt sent or failed, Main loop steered or stopped, reply nudged, answer not sent,
  compaction) also adds one to the `pivot.events` counter by kind and outcome, so how often each happens can be read
  over time (#272) (`packages/host/test/event-metrics.test.ts`).
- A person's message, Main's answer and the send that carried it are linked (issue #1). An answer's Receipt names the
  Trigger it answers (`triggerRef`, also on `Core.read`'s Receipt) and the reply that made it (for Main's `reply` tool,
  its tool call); the `pivot.receive` and `pivot.route` spans carry `triggerId`, the `pivot.outbox.send` span carries
  `triggerRef` and links to the receive span; and Main's copy of the message carries `receivedAt`. Older records lack
  the fields and read as before (`trigger-links.test.ts`).
- Telemetry keeps a permanent daily summary: once a UTC day ends, its spans (by name and low-cardinality attributes
  such as provider, model, role, outcome) and metric series are summed into `telemetry_daily` in `telemetry.sqlite`
  (count, sum, min, max, errors, p50, p90), which raw-telemetry retention never prunes. It runs at open and hourly,
  once per day, and never names an id (`telemetry-daily.test.ts`).
- Every model request says whom it is for: the `pi.ai.request` span (and the `pi.durable.phase` span above it) carries
  `pivot.role` (`main` or `executor`), `pivot.conversation` and, for an Executor, `pivot.ticket`; the request
  metrics (`pi.ai.request.duration`, `pi.ai.first_chunk.duration`, `pi.ai.tokens`, `pi.ai.cost`) carry `role`. Main's
  and the Executors' speed and spend are read without joining responses back to conversations
  (`request-labels.test.ts`, `model-telemetry.test.ts`).
- Each Pivot process records its own open in telemetry (`pivot.process.open`): why the supervisor started it (first
  start, restart after a crash, or a swap with the supervisor's reason), its generation number, and short fingerprints of
  the settings file as parsed, the live settings applied and Main's and the Executors' prompt layers. A prompt or settings change applied while running is
  recorded as `pivot.config.change` with the new fingerprints. Counters `pivot.process.opens` and `pivot.config.changes`
  count both; no file content is stored (`process-telemetry.test.ts`, `supervisor.test.ts`, `hot-reload.test.ts`).
- An answer that never reached its Thread (a `failed` Receipt, shown on the health board as
  `core/answer-not-delivered:<messageId>`) can be closed once a person has seen it:
  `POST /api/receipts/<messageId>/dismiss`, a person's write, calls the new core `dismissReceipt`. It records when and
  by whom on the Receipt, keeps the Receipt and its text, sends nothing, and takes the entry off the health board and
  `pnpm --filter @pivot/host run status`. A Receipt that is not `failed` is refused (`packages/core/test/dismiss-receipt.test.ts`,
  `server-request.test.ts`, `server-http.test.ts`).
- The console's composer takes `/model [provider/model]` and `/thinking [level]` (open the picker, or change to the
  one named), `/copy` (the newest answer onto the clipboard, as written) and `/session` (model, message counts, tokens
  and cost of what the page read, and the conversation's size). Esc in Main's composer while Main works stops Main's
  run, as the header's 중지 does; Esc closes an open menu, picker or panel first and stops nothing in a Ticket's
  composer (`packages/console/test/state.test.ts`, `commands.test.ts`,
  `packages/e2e/test/console/commands.e2e.test.ts`).
- A person can compact a conversation now, Main by default or a Ticket's Executor: type `/compact` in the console's
  composer, optionally with words of what to keep, as in Pi. The command is never sent; its line in the transcript says
  what compacting costs while it runs, offers a Stop, and ends with the tokens before and after and how long it took, or
  why it did not. Typing `/` at the start of the composer opens a command menu that filters as you type (↑ ↓, Tab, Enter,
  Esc, or a click; it fits a phone), and `/help` lists the commands. An unknown `/name` stays in the draft with an error. The core's new `compact` and `abortCompaction` (and `read({ kind: "compaction" })`) go
  through Durable's own compaction, so Main's summary is still the ticket-state snapshot, now with a `kept on request:`
  line for the person's words, and an Executor's summarizer gets them as its focus. A request while one runs is refused
  as busy, a repeat starts nothing, an abort answers once the task settled, and a crash at each step ends in exactly one
  compaction after the reopen. Routes: `GET/POST /api/compaction`, `POST /api/compaction/abort`; the Health board's
  `core/main-compaction` says when one runs. Main gets no tool for it (`manual-compaction.test.ts`,
  `recovery/manual-compaction-recovery.test.ts`, `server-request.test.ts`, `server-http.test.ts`,
  `packages/console/test/state.test.ts`, `packages/console/test/commands.test.ts`,
  `packages/e2e/test/console/slash.e2e.test.ts`).

- A Ticket's view in the console shows the Ticket's state over its conversation and, while the Ticket is in flight,
  a Stop button. The first press asks once and says that a Stopped Ticket never reopens; the second stops it through
  the same core `stop` that Main's `stop_ticket` calls (`POST /api/tickets/<id>/stop`, a person's write that a
  foreign Origin cannot make). The status line says what the core answered, and the view and the list then read
  Stopped. A Ticket older than the list's first page, opened by a link or a kept tab, is read on its own, so its
  state and Stop show too (`server-request.test.ts`, `server-http.test.ts`, `packages/console/test/state.test.ts`,
  `packages/e2e/test/console/ticket-stop.e2e.test.ts` at 1280 and 390 wide).
- An ended Ticket's view in the console opens on its outcome: over the conversation, the outcome in a word, when it
  ended, how long it ran, its Assignments, what its answers cost (marked as a lower bound while older entries are not
  loaded), and the outcome text with its evidence folded under it. A Stopped Ticket, which has no outcome and no end
  time, uses its last activity and says it never reopens. A Completed or Dropped Ticket's composer stays live and its
  label says that sending reopens it; when the core resumes it, the status line says so and the view reads it as in
  flight again (`packages/console/test/outcome.test.ts`, `packages/console/test/state.test.ts`,
  `packages/e2e/test/console/ended-ticket.e2e.test.ts` at 1280 and 390 wide).
- The console's header says when the checkout it runs from is behind its `origin`: a chip beside the instance's name
  reads **최신**, **새 커밋 3개**, **설치 필요**, **빌드 필요** or **확인 못 함** (a detached checkout, a branch with no
  counterpart, git that failed, or a fetch that never reached origin: no guess that everything is current), and its
  popover lists the newest commits, the `Unreleased` changelog lines they added, and what an update would need
  afterwards (a `pnpm install --frozen-lockfile`, the console's build, a restart). It counts from the local refs and
  fetches `origin` at most once an hour per checkout, never prompts for a password and applies nothing; it also names
  the two silent failures behind a pull, a `pnpm-lock.yaml` that is not the lock `node_modules` was installed from (the
  copy pnpm writes at `node_modules/.pnpm/lock.yaml`, compared by content, so identical bytes are settled) and a console
  page older than the `packages/console` source it is built from, and says when origin was last reached as well as when
  it last counted. `update.check: false` turns it off, leaving the header exactly as it was
  (`packages/host/test/update-check.test.ts`, `packages/console/test/update.test.ts`,
  `packages/e2e/test/console/update.e2e.test.ts`).

### Changed

- All interim Reports, including idle and blocked updates, now stay in Main and Ticket history instead of entering Inbox Report lists, unread counts or Report arrivals. Only ready, dropped and failed Reports appear there as Reports. Open question cards and answer documents remain available (`inbox.test.ts` in core and console; `inbox-reports.e2e.test.ts`, `report-answer.e2e.test.ts`).
- The left sidebar's foot is one line: the logo, `Pivot`, the instance's name, then the theme and settings buttons at its
  right end, all on the same row, instead of a brand row above an icon row. The job icon it used to carry is gone with
  the job list's move to the right sidebar (`desktop.e2e.test.ts`; the phone's drawer keeps its second row for the
  connection, the Health board summary and the address).

- The right sidebar splits the way the left one does: its first row switches between **Main** and the **job list**, and the
  job list no longer opens as a body tab. The palette's 작업 목록 row shows that sidebar on 작업, and the choice is kept
  between visits (`pivot.right.view`). Main counts its unread answers only while its own tab is the one shown
  (`desktop.e2e.test.ts`,
  `phone.e2e.test.ts`, `state.test.ts`).

- The new tab's third way in is `Main`, not `Main에게`, and it opens Main's own tab in the centre instead of reaching for
  the sidebar's composer (`desktop.e2e.test.ts`).

- The left sidebar's Main row sits like the rows under it: the same 20 px mark column, the same 8 px gap to its label and
  the same vertical padding, where it was a squat row whose icon started 4 px left of every dot below it
  (`sidebar.e2e.test.ts`, measured in the browser).

- The composer is as wide as the transcript column it answers (`max-w-184`, 736 px) in every tab, so in Main's tab the
  field and the messages above it line up edge to edge instead of the field taking the whole pane
  (`desktop.e2e.test.ts`).

- What the Inbox handled is folded under 처리됨, as the Ticket list folds 종료, and the band no longer offers 되돌리기: a
  handled Report cannot be handled again, so the list is there to look back through. The fold is kept between visits
  (`inbox-handling.e2e.test.ts`, `state.test.ts`; the console's `unhandleReport` action is gone with its button).

- The Ticket list no longer carries an `전체` row: the All transcript is still at `#/all`, with no entry of its own
  (`sidebar.e2e.test.ts`).

- An answer from Main is no longer a popup over the page: the status line now carries only the page's own local
  confirmations (a copy, a stop, a change of the connection), and Main's answers reach the person as a count on Main's
  own rows — the left sidebar's Main row and the phone's Main drawer button, in the Inbox count's shape — until they open
  or look at Main. A screen reader still hears each answer, once per batch, in the page's one live region
  (`announce.e2e.test.ts`, `state.test.ts`).

- 확인함 now ends the document it was pressed on: the Report is handled quietly as before, its tab closes and Main comes
  forward, where the work goes on (`inbox-handling.e2e.test.ts`, `state.test.ts`).

- Main's tab takes Main's place: opening Main as a centre tab folds Main's column, so the same conversation is not
  twice on screen, and a person who opens the column again keeps it open. Closing the tab gives the column back. The
  tab also draws the usage line a Ticket's session has, its composer is as wide as the transcript column, and the `연동`
  chip beside `Main` in the location bar is gone (`desktop.e2e.test.ts`, `state.test.ts`).

- A Ticket row's state dot says what it is: work in flight is the live colour and a Ticket that ended is the quiet one,
  where the two were swapped (`sidebar.e2e.test.ts`).

- A Report without structured parts or an Interview no longer stores an A2UI surface, and the Ticket's own record no
  longer keeps a second copy of one. A `progress` Report stored 516 bytes drawing its own text; the console draws a
  plain Report from its summary, evidence and picture as it did, and a Report with parts draws its surface as before.
  A Report row also stops carrying the lead, evidence and picture beside the surface that binds them. The report tool's
  description stops restating field rules its JSON Schema carries, so the text and schema an Executor reads fell from
  20,277 to 19,244 characters (#443).

- An ended Ticket's summary — its state, when it ended and how long it ran, its Assignments and cost, the outcome text
  and its 근거 — now ends the transcript instead of pinning over it and cutting the outcome off mid-line. An ended
  Ticket draws no head above the transcript, and the summary appears once, after the last entry
  (`ended-ticket.e2e.test.ts`, `ticket-stop.e2e.test.ts`, #422).

- The bar above the body runs on to the window's right edge, so the frame no longer leaves a 44 px strip of its bare
  background along the top-right corner (`desktop.e2e.test.ts`, #413).

- A Report's screenshot can be read: an image in a file picture is now a button, and a click, Enter or Space opens it
  large over the page, fitted to the window and back at 1:1, where a wheel or pinch zooms it and a drag pans it. A file
  picture's HTML document opens full window from its label row, in the same frame that runs no script, and a click beside
  the picture closes either one as Escape and the close button do, with focus back on the card that opened it. The
  diagram viewer keeps its own behaviour and gains the 1:1 button and the click beside the picture
  (`report-picture.e2e.test.ts`).
- npm is no longer the package manager: the repository installs and runs with pnpm 11, pinned in the root
  `package.json`, and `package-lock.json` gives way to a `pnpm-lock.yaml` generated from it. One content-addressed store
  per user makes a worktree's install about ten seconds and 18 MB, and a package imported without being declared now
  fails the type check instead of resolving by npm's hoisting (`110-release-bump.test.ts`, `pivot.test.ts`). npm
  installs pnpm itself, once per machine, where `docs/environments.md` says so.
- A new worktree is `git worktree add <path> -b <branch> origin/dev` followed by
  `pnpm install --frozen-lockfile` in it, the same install a second checkout uses (5.9 s measured on 2026-12-09).
- Every internal dependency now says `workspace:*` instead of the tree's version, and the pnpm setting that existed only
  to make the old pins resolve locally is gone. A release raises ten versions and no pins: pnpm links this tree's
  package at whatever number it carries, so the bump stops rewriting pins and proves the committed lock against the
  bumped manifests instead, while `pnpm run check:release` refuses a pin written by hand as an exact version
  (`110-release-bump.test.ts`, `check-release.test.ts`, `new.test.ts`). `fast-check` is pinned to the exact `4.11.0` it
  already resolved to, and so is the console's `mermaid` at `12.4.1` (`CODING_STANDARD.md`).
- Main's sidebar is the body's width: the two columns beside the left sidebar split what it leaves in half, so Main's chat
  reads at the width the document does, and the body never drops under its 330 px (a 900 px window gives it 330 and Main
  322). Main's width is not a number until a person drags its boundary, and a double-click or Enter puts it back on the
  body's width; 넓게 still widens it to 620 px or 46% of the window for one visit, beside the centre and with no
  boundary, and the line being read at Main's top edge is kept because a re-wrapped column loses the browser's scroll
  anchoring (#334) (`widths.test.ts`, `state.test.ts`, `resize.e2e.test.ts`, `desktop.e2e.test.ts`).
- The console's desktop frame keeps a 28 px status bar across the bottom under all three columns with the connection,
  the Health board summary and the tailnet address. The sidebar footer above it keeps the brand, instance, theme and
  settings; the job list is in the right sidebar. A narrow window's sidebar lies over the centre inside the columns,
  never over the bar (`desktop.e2e.test.ts`, `status.e2e.test.ts`; the phone's left drawer keeps the connection in its
  own foot).
- The console's desktop frame has a full-height left sidebar down to the status bar, a centre with tabs and a location
  bar, and a right sidebar for Main and jobs. Sidebar toggles remain reachable above the body. The left sidebar holds
  the Ticket search and its brand, instance, theme and settings footer (`desktop.e2e.test.ts`, `look.e2e.test.ts`).
- The console's sidebar footer no longer offers the swap-sides button: the Workspace sidebar stays on the left of the
  body and Main on the right, and no stored choice can move them (`desktop.e2e.test.ts`, `state.test.ts`).
- The console's bottom panel is removed, closing the Inbox squeeze in #393: Models and Extensions are a full-page
  **설정** window opened by the sidebar footer's settings button or `Cmd/Ctrl+,` and left by `← 돌아가기` or Esc, which
  returns to the exact view it covered. The job list is in the right sidebar on desktop and the right drawer on phone;
  the phone reaches settings from its left drawer's footer. No panel is drawn at 1440, 1280 or 390 (`desktop.e2e.test.ts`, `phone.e2e.test.ts`,
  `look.e2e.test.ts`).
- The console can hold its appearance: the sidebar footer's theme button cycles system → light → dark and the choice
  is kept for the next visit; with no choice the page follows the system as before (`desktop.e2e.test.ts`).
- The console fits a Mermaid diagram, chart or sequence picture to its card's width, whole, instead of cropping it at its
  natural size. The card's label row carries an expand icon on hover or keyboard focus (always on a phone), and a click
  over the drawing opens it over the page, where a bottom pill zooms, fits and goes full screen, a drag pans, and Escape
  or the top-right close closes it (`report-picture.e2e.test.ts`).
- The console's palette returns focus to a visible control after its action hides the one it would have used - hiding
  Main from the palette lands on the Main toggle - and `]` no longer changes the background while the command palette
  or the new-Workspace dialog owns focus (`desktop.e2e.test.ts`, `phone.e2e.test.ts`).
- The left sidebar no longer offers **새 Workspace 구성해 보기**, its hint or the **새 Workspace** `+`.
  The palette's **새 Workspace…** row is the only entry to the stub dialog (`desktop.e2e.test.ts`).
- The left sidebar holds Inbox and Tickets as tabs, with an optional persisted split to show both. On a phone they
  stay tabbed in a drawer. The new-Workspace dialog returns focus to a visible phone control, either the drawer's
  search or the conversation (`desktop.e2e.test.ts`, `phone.e2e.test.ts`, `sidebar.e2e.test.ts`,
  `left-layout.e2e.test.ts`).
- The palette's Inbox row and `]` act on the mounted shell's Inbox: the desktop sidebar or overlay, or the phone's
  left drawer. The action's label follows that list's visibility (`desktop.e2e.test.ts`, `phone.e2e.test.ts`).
- `verification/ticket-periods/sync-check.sh` finds the commit a rebase merge rewrote, by the patch it carries (`git patch-id`), instead of asking for a follow-up change that only renames the SHA. A merge used to invalidate the `Sync commit` line on every branch, and #356, #359, #362 and #364 existed only to repair it. The check now prints `REWRITTEN` and the commit it used; `UNRESOLVED` remains for a commit whose patch is not in the checkout (`scripts/sync-check.test.ts`).
- A Ticket read no longer walks every `pivot.ticket` task the store ever held. The Health board, `open-tickets` and
  `searchTickets` read a session-scoped list of Ticket ids (`TicketIndexDoc`), written in the same commit as each Ticket's
  record, so a read costs one document and one task per Ticket whatever its history. An upgrade writes the list for the
  Tickets a store already holds, in the same migration that writes their records (`recovery-ticket-record.test.ts`).
- A period's state no longer mirrors the Report counter. `TicketStateValue.reportSeq` had no reader: the Ticket's record
  is the only counter, and a relay key stays unique across generations because the record carries the count
  (`report.ts`, `period.ts`).
- The Inbox's 처리됨 list no longer draws one row's second line over the next row: a row keeps the height its lines
  need, long identity text truncates, and Reports an upgrade sweep handled at one time order by arrival, newest first
  (#401; `inbox.test.ts`, `inbox-handling.e2e.test.ts`).

- A Ticket's follow-up or retry no longer walks every task the store ever held. Each Ticket keeps one record of its own
  (`pivot.ticket-record`): the newest generation's task, the Assignment count, the Executor conversation and the Report
  relay counter. A follow-up, a retry, a stop and a read resolve a Ticket through that record, and the separate Assignment
  counter is gone. A Ticket's work still runs in one Durable task per generation, so a task's terminal state is still what
  says whether the Ticket is open; an upgrade writes a record for every Ticket already in the store before Durable opens
  it, so an existing Ticket is found and still takes a follow-up (`recovery/recovery-ticket-record.test.ts`).
- A Ticket's period no longer waits on a child task that exists only to be aborted. It sleeps on its own
  settle-signal key, and an ending Report (or Recovery, after a crash between the commit and the signal) delivers that
  signal. The wait has no deadline, so a Ticket waiting on a person's answer stays open as long as it takes. Nothing a
  person does changes, and an upgrade moves every in-flight period onto the new wait before Durable opens it, ending the
  old latch records, so a Ticket open during the upgrade still finishes (`follow-lifecycle.test.ts` DR1, `recovery/recovery-report.test.ts`,
  `recovery/recovery-latch.test.ts`, `verification/ticket-periods`).
- The console's Ticket send ends the composer's bottom row 16 px from the pane's edge,
  in line with Main's, as a 28 px brand button inside the one 12 px shell. Sending keeps no undo; the message only
  appears in the transcript (`look.e2e.test.ts`).
- Main's right-sidebar header hides that sidebar, and the tab bar shows its toggle when it is hidden. The same
  conversation can also open in a linked centre tab (`desktop.e2e.test.ts`).
- The console has a command palette on Cmd/Ctrl+K: a search field over the frame's actions (Inbox, Main, new Workspace,
  pin or close tab, Inbox and Main visibility, jobs and settings), run with Enter and closed with Escape (`desktop.e2e.test.ts`,
  `packages/console/test/shortcuts.test.ts`).
- The console uses one palette in oklch at hue 270 for both schemes with a single violet
  accent on the things a person acts with, and a type scale of 11 / 13 / 15 / 19 / 22 px instead of 12 / 13.5 / 15 /
  18 / 22. The page keeps following the system's light or dark setting and its four rules the look test measures:
  contrast at 4.5:1 on every pair, spacing on the 4 px grid, 24 px targets (44 px on a phone) and no sideways
  overflow (`look.e2e.test.ts`).
- A `failed` Report now ends the Ticket's period, as `ready` and `dropped` do, instead of leaving it open. The Ticket's
  status reads `failed` (the console lists it in flight, with a ✗ and "실패"); the Report closes the open questions and
  cannot carry one; a `deliver` or a `retry` on it starts a new period on the same Executor conversation, as they do
  on a faulted one. A retry no longer starts inside an open period: the retry that a full Executor refuses ends in one
  `failed` Report, and a stop on a failed Ticket answers `already_ended`. Upgrading a store that still holds an open
  period with a `failed` Report and no result, or a retry recorded inside a period but not yet started, is not
  covered: such a period stays open as it was, `retry` refuses it (and no longer replays the recorded retry), and only
  a stop or the Executor's own Report ends it; drain such Tickets before upgrading
  (`attention-report.test.ts` QS6, `recovery/retry-core.test.ts`, `recovery/stop-core.test.ts`,
  `verification/ticket-periods`).
- Every conversation, Main's and each Executor's, now follows one run policy set in one place (`harness-settings.ts`),
  and compacts at thresholds chosen by the window of the model that reads it: from a 500k-token window, 32768 reserve,
  40000 kept verbatim and background compaction 65536 below the blocking threshold; from 1M, 60000 kept and 131072
  background; below 500k, Durable's defaults as before. A Main or Executor on a model of 500k tokens or more compacts
  earlier than it did. `runtime.compaction` overrides this for Main alone, field by field, and an Executor never takes
  it; a field it omits stays on the window's thresholds, and the override follows Main when its model is changed with
  `setAgent` (`harness-policy.test.ts`, `136-compaction-policy.test.ts`).
- `extensions.tool-bash.settings.mainCommandSeconds` is now `backgroundSeconds`, because it is no longer Main's alone:
  the same number bounds how long a command may hold its call in either role. A settings file that still names
  `mainCommandSeconds` stops at start naming it; rename the key, or delete it for the default of 60 s.
- A Ticket waiting on its own command is not a stalled Ticket. The core posts a heartbeat in the Ticket's start thread
  every 15 minutes naming the job, how long it has run and the command, with no model turn spent on it; the Watchdog skips
  a Ticket whose own job runs, and starts its stall clock again from the job's end (`jobs.test.ts` JB3b,
  `extensions/watchdog/test/stalled.test.ts` T6).
- A run that ends without a Report while its Ticket has a command running is waiting, not unfinished: the core no longer
  nudges it and no longer ends the Ticket as failed one nudge later. The command's end arrives as the Ticket's next run
  (as a person's follow-up does), and the loop follows that run like any other (`builtin-self-check.test.ts`,
  `jobs.test.ts`).
- Main and an Executor share one shell runner, so a command never holds the run that started it. A command still
  running after `extensions.tool-bash.settings.backgroundSeconds` (default 60) moves to the background as a
  job of that role: Main's, or the Ticket's own for an Executor. A message arriving mid-command frees the call at once,
  and a command without a timeout is killed at 300 s, counted from its start wherever it runs (a call may raise it, up to
  3600, or pass 0 for none). The job's result arrives as a message that starts the next run, everywhere: an Executor's job
  end is handed over by the Executor extension's `deliver`, so the built-in Executor's self-check follows it like any other
  run. A Main job no longer moves to a Ticket of its own: it belongs to whoever started it (`shell-runner.test.ts`,
  `jobs.test.ts`).
- A check runs only the unit tests that import the files a change touched, instead of every test of the
  package and every package that depends on it (`scripts/affected.ts`, `scripts/import-graph.ts`; `--packages` asks for
  the old rule). Over the last 200 commits on dev that takes the median selection from 54 test files to 12. A changed
  prompt file now runs its package's tests, which pin the wording, and a file nothing imports still runs its package's
  tests.
- `pnpm run typecheck` keeps the compiler's build info under `node_modules/.cache/pivot-tsc`, so a check with nothing
  changed typechecks in about 10 s instead of 27 s, and one after an edit in about 12 s (`scripts/typecheck.ts`;
  `--fresh` re-checks everything).
- For contributors: the pre-commit hook runs only `pnpm run check:static` (no tests), so a failing-test-first
  commit needs no `--no-verify`; the pre-push hook runs the static checks and the unit tests the pushed branch reaches,
  under the check lock (`scripts/pre-push.test.ts`). `CHANGELOG.md` merges with Git's union driver, so two pull
  requests that add lines under one heading rebase without a conflict (`scripts/changelog-union.test.ts`).
  `pnpm run check:internal-config` also flags a skill inside a person's own agent folder and, when
  `$PIVOT_PRIVATE_WORDS` or `~/.config/pivot/private-words.txt` exists, the words it lists
  (`scripts/check-internal-config.test.ts`).
- A per-change e2e run (`check:dev`, a pull request's CI) leaves out the console browser suite; `--with-console` or
  `PIVOT_E2E_CONSOLE=1` includes it, and `pnpm run check` and a push still run it (`scripts/e2e-affected.test.ts`).

- Main can acknowledge a saved Ticket while Discord opens its thread, and a saved delivery before the Executor receives it (`create-ticket.test.ts`, `follow-deliver.test.ts`).
- `write` and `edit` now take any path, absolute or `../`, in every role: an Executor is no longer held to its
  Ticket's directory nor Main to its working directory, so either can edit a worktree, the shared checkout or its own
  instructions without falling back to `sed` through `bash`. `read` was never confined
  (`packages/core/test/executor-workdir.test.ts`). The Executor's work-directory line now says it covers the files a
  Ticket makes for itself, so a file the work names elsewhere is changed in place instead of the Executor stopping to
  ask (live runs: 1 of 1 blocked before, 3 of 3 edited and created files there after).
- The Executor's prompt gains one line: read, create and change files with `read`, `write` and `edit` wherever the
  file is, and keep `bash` for commands rather than `cat`, `sed`, `printf` or a heredoc. Over five file tasks run three
  times each (15 Tickets), `bash` calls that changed a repository file fell from 6 to 0, `edit` calls rose from 9 to
  19 and `write` from 3 to 14, every Ticket still succeeded, and cost per Ticket rose about 8 %. Reading stays in
  `bash` either way.
- Main's and the built-in Executor's prompts now carry pi-coding-agent's default tool sections: a preamble naming the
  role ("You are Pivot Main, a coding assistant running inside Pivot…" or "You are a Pivot Executor, …"), a `<tools>`
  list with one line per offered coding tool, and a `<rules>` list with pi's guidelines for `read`, `write` and `edit`.
  Pi's "Use bash for file operations like ls, rg, find" and its harness-docs section are left out. For the Executor,
  on the same five tasks run three times again (a live scratch run, 15 Tickets, with pi's unnamed preamble), every
  Ticket still succeeded with no file changed through `bash`, turns per Ticket fell from 5.9 to 4.9 and cost from
  $0.064 to $0.055. With the role-named preambles (a live scratch run, 15 Tickets), every Ticket succeeded, no
  repository file changed through `bash`, Main opened all 15 Tickets and used no file tool itself, and an Executor
  averaged 5.1 turns and $0.065. The wording is pinned by `prompt-files.test.ts` and the offered-tool filtering by
  `builtin-executor.test.ts`.
- The Executor's `read` rule also names `cat`, `head`, `tail` and `sed -n`: "call read, not cat, head, tail or sed -n
  through bash; read only the range you need". On five tasks with a 4,800-line file, five modules, a PNG and two small
  edits, run three times (a live scratch run, 15 Tickets per side), `read` calls rose from 4 to 8 (including ranged
  reads of the large file) and shell reads of a file fell from 20 to 16, every Ticket still succeeded, and cost per
  Ticket went from $0.064 to $0.062.
- Main no longer gets the skills list by default: the skills entry takes `extensions.skills.settings.scope`
  (`executor`, `main` or `both`, also switchable on the Entries panel) and serves the Executor alone when the setting is
  absent. A settings file that names no scope, as every one written before this does, stops giving Main the list at its
  next start; set `"scope": "both"` to keep it. On the dev instance the list was about 19.5k characters of Main's
  prompt on every request. `pnpm --filter @pivot/host run prompts` now prints each role's skills
  (`extensions/agent-skills/test/contract.test.ts`, `packages/host/test/agent-entries.test.ts`,
  `packages/core/test/main-agent-entry.test.ts`).
- A resumed Ticket re-selects its Executor's extensions from the current settings instead of keeping the ones its
  conversation was created with, so a change to an agent entry's scope reaches it at its next
  Assignment (`packages/core/test/agent-settings.test.ts`); an Assignment already running keeps what it started with (untested).
- The outbox sweeper no longer stores a `pivot.recovery.outbox` span (nor the `pivot.outbox.opening` span under it)
  for a pass that found nothing queued. The first
  pass of each process and every pass with a queued answer or opening line are still recorded. On the dev instance the
  idle passes were 20,151 of 30,953 spans in a week, all with zero counts (`recovery/recovery-outbox.test.ts`).
- A Report's entry in Main's conversation now keeps the question it asked, its blocking flag and which questions stay
  open after it, and a Trigger's delivery record keeps when each answer was handed to the Ticket. Both outlive the
  Ticket, whose own state document goes when it ends, so the time a Ticket waited on a person can be measured
  afterwards (`attention-answer.test.ts`, "AW-keep").
- Raw telemetry (`telemetry.sqlite` spans and metric rows) is kept 90 days instead of 7, set by the new
  `telemetry.retentionDays` (a whole number of days, at least 2; a new process applies it). Telemetry recorded from
  now on is kept 90 days by default; what an older release already pruned cannot come back (`telemetry.test.ts`, `config.test.ts`).
- Main's requests to an Anthropic model now ask for the one-hour prompt cache, so Main's long context can be read from
  the cache, not written again, when its next request comes five to sixty minutes after the last one (a person's message
  or a Report arriving after a pause; on the prod instance seven such requests were 32% of the first 5.5 hours'
  spend). Executors are unchanged, and a model whose `compat.supportsLongCacheRetention` is `false` in Pi's `models.json`
  keeps the short cache for Main too. The one-hour cache writes cost 1.6 times the five-minute writes
  (`packages/core/test/main-cache.test.ts`).
- The console is now a React 19, TypeScript and Tailwind app built with Vite (`packages/console`), replacing the
  hand-written ES modules under `packages/host/src/server/static/`. What a person sees and does is meant to be
  unchanged: the same layout at desktop and phone widths, the same URLs, keys and Korean wording. What changes is how
  the page reaches the host: it is built, to `packages/console/dist/` (`pnpm run build:console`), and the host serves
  those three files. A checkout builds it before the supervisor starts and in the gate of every change (so
  `pnpm start`, `pnpm run start:dev` and the dev loop keep working), and a release carries the page built from its
  tag (`scripts/build-release.mjs`), so an installed Pivot needs no toolchain. `pnpm run start:direct` builds the
  page first in a checkout and starts at once where `pivot-release.json` is present. The gate builds into a
  directory of its own and replaces the files in `dist/` only after the type checks and the config check have passed,
  each by a rename, so a change that fails the gate keeps the old process and the old page, and the host never
  reads half of a file. The host sends the page with `Cache-Control: no-cache` and an ETag. **One restart of the
  supervisor is needed once:** a checkout whose supervisor started before this change has no page build in its gate,
  so install the dependencies (`pnpm install --frozen-lockfile`) and restart the supervisor when you pull it (docs/environments.md). For work on the page alone,
  `PIVOT_URL=http://127.0.0.1:<port> pnpm --filter @pivot/console run dev` serves it with hot reload against a running host
  on 127.0.0.1 only; its `/api` proxy lends the host's Origin to the dev page alone and refuses a write with a
  missing, `null` or foreign Origin with 403 (`packages/console/test/dev-proxy.test.ts`,
  `packages/host/test/console-page.test.ts`, `packages/e2e/test/console/`).

- `runtime.compaction` tunes Main only, including when an existing Main Session reopens. Executors use the shared window-aware defaults
  (`packages/core/test/136-compaction-policy.test.ts`).

- The console's live region announces finished answers once per batch and each change in connection state. It does
  not announce answers loaded from history or repeated failures in the same connection state; Main's visible unread
  count is separate from the status line's local confirmations. Browser tests also check that glyph-only buttons have
  accessible names in both layouts (`announce.e2e.test.ts`, `status.e2e.test.ts`).

- The console's sidebar lists every Ticket in flight, however many newer ones there are: it reads them by status and
  follows the list's cursor to its end, where it used to read one page of 20 and lose a quiet Ticket past it. Blocked
  Tickets come first, then Attention, each longest-waiting question first, then the rest by newest activity. Each row
  says its state in a word beside its glyph (진행 중, 대기 중, 질문 있음, 답 필요, 오류, 완료, 중단, 중지됨), and a reader hears
  the title, the word and the age. The finished section counts every finished Ticket and shows them 20 at a time
  behind "더 보기" (`packages/console/test/ticket-list.test.ts`, `packages/console/test/state.test.ts`,
  `packages/e2e/test/console/sidebar.e2e.test.ts` at 1280 wide).

- The console says its connection and the Health board in words. The connection is live, reconnecting, or, after
  three failed attempts in a row, "Pivot에 연결할 수 없습니다" with a Retry; both down states give the time Pivot was
  last heard from, and the raw error sits apart from the label. The Health board is one line ("점검 N개 모두 정상" or
  "점검 N개 중 k개 주의 필요") whose entries open above the status bar, those not ok first; a failed read keeps the
  last state and says when it was read. A failed read of the Ticket list keeps the list, marks it stale with the time
  it was read, and no longer marks the connection down (`packages/console/test/connection.test.ts`, `packages/console/test/state.test.ts`,
  `packages/e2e/test/console/status.e2e.test.ts` at 1280 wide).

- The composer on a Ticket, or on a Report with open questions, names one destination through the footer recipient
  menu; the label, hint and placeholder name the same place. A Stopped Ticket's composer sends to Main, cannot switch,
  and says the Ticket does not resume, instead of a delivery the core refuses. `POST /api/say` about a Ticket that
  another source started no longer answers 400: Main gets it in the
  console's home Thread, its first line naming the Ticket, so Main never answers in a Thread another source owns
  (`packages/console/test/destination.test.ts`, `packages/console/test/state.test.ts`, `server-http.test.ts`,
  `packages/e2e/test/console/composer-destination.e2e.test.ts` at 1280 and 390 wide, `report-answer.e2e.test.ts`).

- The console's tab title names the open view first, then the instance (`Main · <instance>`, `<Ticket title> ·
  <instance>`, a long title cut at 60 characters), so tabs and the history list tell views apart. A reload while the
  host is down keeps a Ticket's address, and the next reload opens it (`packages/console/test/state.test.ts`,
  `packages/e2e/test/console/view-url.e2e.test.ts`, which also checks reload, Back and Forward, a pasted address, and
  one read for an unknown Ticket).

- The console picks its layout from the window's width: at 720 px and under it shows the phone layout, one screen at a
  time with a way back to the list of conversations; wider, the desktop layout. Rotating a phone or resizing the
  window swaps the layout in place and keeps what is open, the draft, the caret and the reading position. The open
  view is in the address (`#/main`, `#/all`, `#/ticket/<id>`), so a reload, Back and a copied link open the same
  thing in either layout; a link to a Ticket the host does not know opens Main (`packages/console/test/state.test.ts`,
  `packages/e2e/test/console/shells.e2e.test.ts`).
- The console's desktop layout keeps a Ticket or Report in a centre tab while Main can stay visible in the right
  sidebar. Main can also open as a linked centre tab. Opening an existing tab focuses it; ArrowLeft, ArrowRight and
  Delete navigate or close tabs, closing the open tab selects its neighbour, and reload restores tabs and selection.
  All remains at `#/all` for open Tickets, without Main's entries. At narrow desktop widths the left sidebar overlays
  the body and closes on a pick. Composer inputs have a visible label and an example placeholder
  (`packages/console/test/tabs.test.ts`, `packages/console/test/state.test.ts`, `packages/console/test/shortcuts.test.ts`,
  `packages/e2e/test/console/desktop.e2e.test.ts` at 1440, 1280, 800, 768 and 721 wide).
- An opt-in loop stop for Main (`main.loopRounds`, off by default): with a count N set, a Main run that sends the same
  tool calls with the same arguments N rounds in a row, with no new input, is told it is repeating itself, and if it
  sends those same calls N more times its run ends. What queued behind the run (a Report, a job's result, a person's
  message) is then delivered instead of waiting for the loop (#44: a Ticket's result never reached its thread while
  Main called `find_tickets` 285 times), nothing queued is withdrawn and no Ticket is touched. A person such a run still
  owed an answer, whether it was ended or stopped with no text after the warning, is asked for once more, as the reply
  nudge does, also after a restart that changed the setting. Same arguments in another key order are the same call.
  Results are not compared, so a call whose answer changes can still count as a repeat; that is why it is off unless
  set. The log lines `pivot: main loop steered` and
  `pivot: main loop stopped` are best-effort notices, not proof of either effect. Executors are not covered: the
  built-in Executor keeps its `maxTurns` policy (`packages/core/test/140-loop-stop.test.ts`).
- The console reads in Korean, with Pivot's own nouns (Ticket, Executor, Main, Report and the rest of the glossary)
  kept in English; ages read "n분 전", "어제" for yesterday. Its look follows fixed rules in light and dark, with a
  system, light or dark theme choice: a five-step type scale (11 / 13 / 15 / 19 / 22 px, 16 px phone inputs), spacing
  in steps of 4 px, text at 4.5:1 contrast or more, targets of 24 px (44 px on a phone), a 2 px focus ring inside
  every control, and no animation under reduced motion; red marks only errors. A skip link is the first stop, one
  status line says what a send, a stop, a model change or a job kill did, icon buttons are named, the model and
  thinking toggles name the picker they open, and Escape closes an open picker or settings view and returns
  focus to what opened it (`packages/e2e/test/console/look.e2e.test.ts` at 1440, 1280 and 390 wide in light and
  dark, `packages/console/test/state.test.ts`, `packages/console/test/time.test.ts`).
- On the phone, the tab bar has an Inbox/Ticket drawer button on the left and a Main drawer button on the right,
  above the location bar and the open document. The right drawer has Main and jobs; the left keeps Inbox and Tickets
  tabbed. Opening a document closes the drawer, and the document under an open drawer cannot be reached until it
  closes. The composer stays above the on-screen keyboard, long words and usage lines wrap inside the screen, and
  touch targets stay 44 px (`packages/console/test/state.test.ts`, `packages/e2e/test/console/phone.e2e.test.ts` at
  390×844 and 320×640 in light and dark, `look.e2e.test.ts`).
- Stop now cancels Main's run through Durable's conversation abort instead of aborting tasks one by one. It still
  leaves background work running and keeps queued Triggers, Reports, job results and reply nudges for the next run,
  now using `onAbort: "keep"` (#137; `packages/core/test/jobs.test.ts` JB6).
- Pivot now runs on the pi packages at 1.7.0 (it was 1.5.0: Durable, Chord, pi-ai, Codemode and the coding agent move
  together). Back up `pivot.sqlite` and `telemetry.sqlite` before the first start on it, because the upgrade is one way
  for stored state. The first start migrates `telemetry.sqlite` in place, and a 1.5.0 build then refuses to open it, so
  an older release does not start until the file is restored from the backup or deleted (at most 7 days of spans are
  lost). A generation or tool task still running in `pivot.sqlite` is saved at a newer version when it next commits,
  and a 1.5.0 build blocks it. `pivot update` now backs up `telemetry.sqlite` with `pivot.sqlite` and puts both back
  when the update fails, while an explicit `pivot rollback` switches releases and restores no data. The update's
  offline config check, run before anything switches, fails on a configured model that Pi's 1.7.0 catalog no longer
  lists (for example `openai/gpt-5-chat-latest`). Model requests keep their `pi.ai.request` span, which the 1.7.0
  runtime still does not open (`scripts/pivot.test.ts`, `packages/host/test/model-telemetry.test.ts`).
- The console's status line and its tooltip show the cache hit rate with two decimals (`적중률 99.85%`, was `99.9%`),
  so responses over a context near a million tokens, which one decimal all read as 99.9%, can be told apart. The
  context-use share keeps one decimal (`packages/console/test/status.test.ts`).

### Fixed

- A check that holds the machine's slot no longer dies when a queued session's connection resets: the slot answers each waiter on a socket with its own error listener, so the run under it finishes with its own result instead of stopping with no summary (`machine-slot.test.ts`; the new test fails on the base with `read ECONNRESET` and passes with the fix).

- Successful slotted commands no longer intermittently leak Bash's internal job-control diagnostics to stderr. The bypass test also releases its holder on assertion failure instead of hanging the unit worker (`machine-slot.test.ts`; Linux amd64 watcher stress reproduction).

- Returning to a long Ticket summary preserves its reading position after the entrance animation settles. The newest row still fades in, without temporary movement distorting scroll anchor measurements (`console/ended-ticket.e2e.test.ts`).

- Interim Reports with questions retain their Inbox decision entry, answer document and structured answer controls while the Executor keeps working. Their Report bodies stay Main-only (`core/test/inbox.test.ts`, `console/test/fold.test.ts`, `console/report-answer.e2e.test.ts`).

- Interim Report bodies, including Executor notes and explicit progress, stay only in Main and Ticket history, with full text and no Inbox Report arrival, unread count or Report-tab arrival link. Heartbeats, notes and explicit progress share a per-Ticket three-minute minimum interval with a remaining-seconds refusal (questions and non-progress states bypass it); heartbeats retain their fifteen-minute cadence. Eligible notes reach Main immediately; guidance reserves them for findings, plan changes, risks and decisions rather than routine step completions (`core/test/inbox.test.ts`, `core/test/progress.test.ts`, `console/test/inbox.test.ts`, `console/test/fold.test.ts`, `console/inbox-reports.e2e.test.ts`). Live model behaviour is untested.

- Report composers ignore staged questions from other Reports of the same Ticket and keep follow-ups tied to the displayed Report. Sending waits for that Report's reference to load; a guarded send preserves the draft instead of posting without context (`state.test.ts`, `report-answer.e2e.test.ts`).

- Console question cards stage choices without their own text fields or submit buttons. Answer one open question from
  the normal Ticket or Report chat composer, without an answering banner. A staged choice or the last focused question
  selects the target; otherwise the latest open question is answered. The Ticket recipient menu offers a normal Executor message
  instead. Choices and comments keep the existing answer format and failed answers reuse their request id. Desktop joins phone in placing the recipient
  selector before model and thinking in the footer. The session usage line keeps that session's own tokens, cache rate,
  cost and context use (`state.test.ts`, `interview.test.ts`, `interview.e2e.test.ts`, `report-answer.e2e.test.ts`,
  `composer-destination.e2e.test.ts`).
- The phone console uses compact typography and spacing, with a shorter composer and a compact recipient pill
  beside the Ticket composer's model and thinking controls instead of an ambiguous arrow chip. Long phone drafts stop growing at 160 px; touch targets remain 44 px and fields
  remain 16 px to avoid focus zoom. Desktop sizing is unchanged (`console/phone.e2e.test.ts`, `console/look.e2e.test.ts`).
- Console shortcuts share one registry for dispatch, help and palette hints, including divider, picture and slash-menu keys. Ctrl+W and Option+M no longer intercept editable fields, Shift+Tab changes thinking only inside a composer textarea, and Mac Control+K keeps its native editing meaning. Only plain Enter sends from the composer; exact modifiers, IME/Safari 229, consumed events, action repeats and topmost overlays are guarded (`shortcuts.test.ts`, console browser tests).
- Sidebar Inbox new arrivals show one combined unread count on the section heading instead of repeating a badge per Ticket. Report unread marks and attention-group counts remain; the sidebar's empty completion message is removed while the centre summary stays (`inbox-handling.e2e.test.ts`, `inbox-reports.e2e.test.ts`).
- The left sidebar's Ticket tab badge counts only running work (`working` and non-blocking `attention`), not every Ticket. The `Tickets` heading above search keeps its total (`ticket-list.test.ts`, `sidebar.e2e.test.ts`, `left-layout.e2e.test.ts`).
- Moving to Main now closes already-read ordinary progress Report tabs, not just opening another progress Report.
  Unread, unloaded, result and question tabs stay. Selecting Main focuses its composer without resetting the draft or
  caret. Ctrl+W closes the current centre tab when the browser delivers the key; the palette also offers a close action
  and the shortcuts sheet lists it. Browser-reserved Ctrl+W cannot be intercepted (`state.test.ts`, `shortcuts.test.ts`,
  `desktop.e2e.test.ts`, `inbox-reports.e2e.test.ts`).
- Main answers now show Markdown images inline by default (HTTP(S), image data URLs and local images inside the instance's
  ticket tree), including while streaming. Local images use the host's bounded, symlink-confined file reader; Report file
  paths retain their stricter Ticket-relative boundary. Main's existing tables, lists, code and Mermaid diagrams share
  the Report Markdown renderer (`markdown.test.ts`, `server-file.test.ts`, `main-media.e2e.test.ts`).
- Choice questions automatically offer 선택 안함 in both the Interview card and Report document. The shared composer
  accepts an additional comment without replacing the selected option; declining can also carry a comment, and typing
  without a pick still works. Plain-text relays list the options and explain the same reply format
  (`interview.test.ts`, `report.test.ts`, `interview.e2e.test.ts`, `report-answer.e2e.test.ts`).
- Inbox questions keep their actual text and an answer link even in collapsed Ticket groups. The link names the
  question's Report independently of Main's loaded history; plain and legacy blocked questions get a free-text
  Interview surface instead of landing only on a Ticket session. Choice questions show previews and a none-of-these
  row, with additional comments entered in the shared composer (`report-entry.test.ts`, `report.test.ts`, `interview.test.ts`,
  `interview.e2e.test.ts`, `report-answer.e2e.test.ts`).

- Tickets and their Reports use concise work titles rather than brief or summary excerpts in the Inbox, Ticket list,
  tabs and Report arrivals. Inbox items are grouped under their Ticket's title and alias, with every question and any
  final Report together and attention/unread counts on the group. Each group can fold, with a browser-saved expanded
  or collapsed default in Settings → Inbox; the handled section keeps its own fold. Read legacy interim-report tabs
  replace each other across Tickets, while final Reports, question and unread documents stay open
  (`inbox.test.ts`, `state.test.ts`).
- Stable per-instance aliases such as `T-11` replace slug-plus-hex display IDs in the console
  and messenger-facing cards; tools also accept the aliases. Existing Tickets are numbered in original creation order
  on upgrade, without changing their canonical keys (`ticket-names.test.ts`, `render.test.ts`, `inbox-reports.e2e.test.ts`).
- Settings follow the spacing grid and keep phone selects at 16px even outside the inert shell (`look.e2e.test.ts`).

- Main's prompt and the Executor's report tool now tell models to write links a person should open as bare URLs or
  markdown links, not inline code, so those links can stay clickable; paths, commands and code still use backticks
  (`prompt-files.test.ts` pins the wording; model compliance is untested).

- A Report whose surface the page cannot read no longer falls back silently: the browser console gets one line naming the
  surface id, the catalog and the reason, and a stored picture kind the page does not know is named in the card instead
  of vanishing. The core also stops writing the unused `records` object into every surface, and core's report catalog and
  the page's registry now fail a test when a component or a prop exists on one side only
  (`report-surface.test.ts`, `surface.test.ts`, `report-catalog.test.ts`, `report-surface.e2e.test.ts`, #442).

- The Health board lists one row per part. A Discord messenger reports `connection` and `catch-up` through both halves
  of its surface, so both rows appeared twice and the header's count said 5 parts where there are 3; two reports for one
  key are now one row, and the worse status wins (`read-health.test.ts`, RH4).

- A Ticket's Executor runs pnpm in its own worktree with its own `HOME`: the host reads the store its install came from
  and hands it to every shell as `pnpm_config_store_dir`, so pnpm no longer reads the worktree as a tree from another
  store, which aborted an install with no terminal (`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`) or warmed a second
  store of the same packages in a fresh one (41.4 s and 729 MB measured; 17.5 s from the person's store with the fix).
  `pnpm-store.test.ts` reads the manifest and `bash.test.ts` proves the named store reaches a child and that pnpm answers
  it rather than a store under the shell's `HOME`.

- An Inbox Report row opens the exact Report's document tab without depending on Main's loaded history. The
  `Main 대화로` action can read older Main pages back until that accepted Report is found and focused. Its place in
  the Ticket's Report count identifies it; a legacy row from before the count opens Main without focusing a card
  (`inbox-reports.e2e.test.ts`, `inbox.test.ts`).

- Reading a Report sends no note to Main or the Ticket's Executor. Interim Reports cannot acquire Inbox read or
  handled marks. A quiet reading never wakes an Executor to answer a note that says no reply is needed, avoiding
  a read-and-report loop (`packages/core/test/inbox.test.ts`).
- A Mermaid fence that does not parse no longer leaves Mermaid's "Syntax error" diagram at the bottom of the page,
  outside the card: the renderer suppresses its own error drawing, so the fence keeps its source and the note inside the
  card and nothing is appended to the page body (`report-picture.e2e.test.ts`).
- A console left open across a deploy or a dev rebuild reloads itself within a minute, and when its window is focused
  again, instead of keeping the bundle it loaded. After #378's renderer shipped, a page opened before the rebuild drew
  answers only when they committed, which reads as the answer arriving all at once. Its baseline is the bundle the
  document is running, named in the page the host served (`/app.js?v=<digest>`, read from the module's own URL), so
  neither a request nor an HTTP-cache answer can make a newer deployment look like the page's own code; the page then
  revalidates `app.js` on the Health cadence, takes a new id only once it held for a second read (a build being written
  is readable while its file is partial), and holds the reload while a message is being sent, including one that starts
  while a check is in flight. Drafts live in storage and the URL names the view, so the reload gives back the same page
  (`state.test.ts`, `server-http.test.ts`).
- A retry of a Ticket whose last run the provider refused for the request's size compacts the Executor's conversation
  before it sends the new Assignment, and runs that Assignment in the compacted conversation. Before, the retry reused
  the same lane and the same oversized request went out again, to the same refusal. Whether the failure was that refusal
  is decided in one place (`overflow.ts`): pi-ai's own classifier, plus the wording of the relay in #341 ("The request
  exceeds the model's context window."), which pi-ai 1.7.0 reads as an ordinary model error. Only a compaction that
  produced a summary lets the Assignment start: one that ended failed or aborted leaves the context the provider just
  refused, so the Assignment's failed Report names the reason instead of sending that request again. The compaction
  request id is the generation's, so a start Recovery repeats follows one compaction instead of starting another, and a
  retry whose request was recorded before a crash adopts that request itself, because Recovery runs assignments before
  compactions (`341-executor-model-error.test.ts`).
- An Executor run that ends on a provider failure is no longer sent the same prompt again at once. A rate limit, a server
  error or a dropped connection is resumed after 1, 5, 15 and 30 minutes (four times at most); a refusal a resume cannot
  cure, a context overflow above all, ends the Ticket's run with one `failed` Report that quotes the provider. A job's
  end handed to an Executor is now a delivery of the Ticket's open period, recorded under the job's key, so a restart
  hands it over again and the resumed run is not lost with the process (#341; `builtin-self-check.test.ts`,
  `341-executor-model-error.test.ts`, `346-job-end-restart.test.ts`).
- A retried or resumed Ticket whose Executor conversation was compacted past the Ticket's first brief gets that brief
  again with the new Assignment; before, the model saw only the retry or the person's new message and the original
  request survived only as the summary's paraphrase. The built-in Executor asks the conversation whether it still reads
  the brief (`ExecutorConversation.reads`) before it sends a later Assignment (`136-compaction-policy.test.ts`,
  `builtin-executor.test.ts`).
- A test run from a commit or push hook can no longer rewrite the repository being committed: the runners start
  `node --test` without the repository variables git exports to a hook (`GIT_DIR`, `GIT_INDEX_FILE` and the rest of
  `git rev-parse --local-env-vars`). A fixture that made its own repository in a temporary directory had acted on the
  outer one, and from a linked worktree wrote `core.bare=true` into the shared checkout's config, after which
  `git status` and `git pull` there failed with "must be run in a work tree" (`scripts/affected.test.ts`,
  `scripts/test-unit.test.ts`).
- `check:changed` no longer records a tree it did not check when a file was rewritten at the same size within the
  second its index was written, so the pre-commit hook cannot skip a commit holding the unchecked content
  (`scripts/checked-tree.test.ts`).

- Pivot recognizes a Discord reply that landed on the last try even if its confirmation was lost. It no longer reports
  that reply as failed or posts a redundant ticket notice (`ticket-start.test.ts`).
- The console's transcript column now has the composer's width and left and right edges in Main and in a Ticket,
  with or without scrollbars, and a long code line scrolls inside its block instead of widening the transcript. Both
  caps come from the same 736 px theme width, so they also line up at a larger root font size
  (`packages/e2e/test/console/look.e2e.test.ts`; the font-size case is checked on the built CSS only).
- A Report in the console shows only what the Executor wrote: Main's relay lines (`evidence:`, questions, `status:`,
  `title:`, `threads:`) no longer appear under it. Its text and an ended Ticket's outcome are drawn as Markdown (a code
  block's 복사 button works in the outcome too), and its evidence sits in its own folded 근거 block. The core's entries carry the Report's own fields (`report`) for this
  (`packages/core/test/entries.test.ts`, `packages/console/test/render.test.ts`,
  `packages/e2e/test/console/ended-ticket.e2e.test.ts`).
- Restarting Pivot no longer lets Tickets exceed the Executor's session limit while a ready Report is settling (`external-executor-recovery.test.ts`).
- Follow-ups can no longer start work on a Ticket refused at the Executor's session limit. A session that survives a
  crash still counts toward that limit (`executor-sessions.test.ts`, `external-executor-recovery.test.ts`).
- Recovery and retry do not start a Ticket period once its result is recorded or it has ended. A follow-up can resume
  a settling Ticket without first timing out when the start phase is also finishing (`external-executor-recovery.test.ts`,
  `retry-core.test.ts`, `follow-resume.test.ts`).
- Tickets no longer wait for an extra Executor response after the Executor reports that the work is ready or dropped
  (`packages/core/test/builtin-executor.test.ts`).
- The first ready or dropped Report is final for its Ticket period. Later Reports cannot replace it or send a duplicate
  result to Main, even before the period finishes settling (`packages/core/test/report.test.ts`).
- After a restart, a reply found in Discord history suppresses the Ticket's fallback opening line without posting the
  reply again (`extensions/messenger/test/send-retry.test.ts`, `packages/core/test/ticket-start.test.ts`).
- Retrying a failed send to a Ticket reuses the original message ID, so a hand-over interrupted by a restart can
  finish without sending the text twice (`packages/console/test/state.test.ts`, `packages/core/test/receive-deliver-to.test.ts`).
- `pnpm --filter @pivot/host run usage` counts a messenger message as answered by a `reply` only once that reply's Receipt was sent, and
  measures the person's wait to the first reply that was sent; a reply still pending, or into a Thread that was gone,
  no longer counts (`packages/core/test/usage.test.ts`).
- A long Discord answer whose fenced code block is cut between two messages no longer leaves one message with an
  unclosed block and the next starting mid-block: the first piece closes the fence and the next reopens it with the same
  info string, within the same per-message budget. A text with no fence, or with one inside a list item or a
  quote, is cut as before; tables still arrive as raw `|` lines (`extensions/messenger/test/split-send.test.ts` S7, S8).
- `executors.builtin.images` again decides how `read` prepares a large image: `read` uses the processor the host builds
  once per process (now handed to every entry as `HostServices.images`) instead of a Photon of its own, so
  `images: false` turns downscaling off again (a large image is then refused), as it did before `read` moved into
  `@pivot/coding-tools`
  (`packages/core/test/builtin-resources.test.ts`).
- A console build that fails while the gate publishes it no longer leaves a mixed page: the three page files are copied
  beside their targets before the first is replaced, and a replacement that fails puts back the files already replaced,
  keeping the old copy aside if even that fails (`packages/host/test/console-page.test.ts`).
- A console page publish retried after a failed rollback no longer deletes the old copy that rollback kept aside: the
  retry puts that copy back first. A backup an earlier successful publish failed to remove is cleared instead of put
  back, so a retry that fails still leaves that publish's page; and a backup name still linked to the live file no
  longer makes every later publish fail (`packages/host/test/console-page.test.ts`).
- In the console, the Enter that commits a Korean, Japanese or Chinese syllable no longer sends the message early or
  cuts its last syllable off: the composer does not send while an input method is still composing (`isComposing`, or
  `keyCode` 229 in Safari); the next Enter sends the whole text once (`packages/console/test/shortcuts.test.ts`,
  `packages/e2e/test/console/composer-ime.e2e.test.ts` in Chrome; not tried with a real input method).
- In the console, a model saved for Main in the Models view now shows in Main's composer at once, and a thinking-level
  change made from the composer keeps that model: the level-only write names no model, and the host keeps the one its
  settings file holds when it takes the write, under the settings lock (`POST /api/models` accepts Main's level without
  a model; #220; `packages/console/test/state.test.ts`, `packages/host/test/models-panel.test.ts`).

- A background job that finishes while Pivot is checking on it is reported as finished with its exit code, not as
  lost. The check read the exit file, then looked for the process, and a job that ended in between was recorded `lost`
  even though its exit file said 0; it now reads the exit file again after seeing the process gone. This was the
  intermittent #105 timeout on Ubuntu CI (#142; `jobs.test.ts` JB12).

### Removed

- `wait_for` is gone, in both roles: `bash` backgrounds a long command and its result arrives as a message that starts
  the next run, so there is nothing left for a poll tool to do. `tool-wait-for` is no longer a default entry, so a settings
  file that does not name it loses the tool; one that does names a tool the package no longer serves and stops at start
  naming it.
- For contributors: `npm run check:size`, its baseline and its place in the checks; there are no size limits.
- `prompts.projects` (once `instructions.projects`): it quoted the same checkouts' `AGENTS.md` into every Executor,
  whatever its Ticket worked on, and only after the checkout was pulled. A Ticket names its repository as a workspace
  instead. A settings file that still has `prompts` or `instructions` stops with exit 78 until `pivot migrate
  --settings-only` deletes the key (`packages/host/test/config.test.ts`, `packages/host/test/migrate.test.ts`).
- `pivot instructions`, `npm run instructions -w @pivot/host` and the settings key `instructions`, the three leftovers
  of the rename to `prompts`. Use `pivot prompts`. A standalone launcher saved before this release
  still answers `pivot instructions` (as `prompts`) until it is refreshed; the launcher in this tree has no such alias.
  `migrate --settings-only`, which `pivot update` runs, deletes the key with `prompts` (above); a checkout that is not migrated
  stops at start with exit 78 and a line naming the migration (`packages/host/test/migrate.test.ts`,
  `packages/host/test/config.test.ts`, `scripts/pivot.test.ts`).

Version 0.4.0 was prepared during this release but never tagged or published, so the next number after 0.3.1 is 0.4.1.

## 0.3.1 — 2026-12-03

### Added

- GitHub's web issue flow offers bug and task forms, and a new pull request has a template (#252).

### Changed

- A new Ticket's thread no longer gets the core's `On it: <title> (ticket <id>)` line. `create_ticket` tells Main the
  Ticket's id, title and thread, and Main says in that thread, in the person's language, that the work started: the
  core no longer writes into a person's thread on Main's behalf; calling it again for the same Ticket does not ask for
  a second announcement. If Pivot cannot establish that it posted in the thread within a minute, the core attempts one
  fact-only line, `ticket <id> opened: <title>`, and the host logs `pivot: ticket unanswered`
  (`ticket-start.test.ts` TS1-TS4, `create-ticket.test.ts` C15-C17, `s1a.e2e.test.ts`). This replaces 0.3.0's
  instruction that Pivot sends the start notice (#94).
  An earlier Discord post confirmed during a retry does not cancel the fallback. A channel that cannot prove a post
  came after the opening may get the fallback as well as Main's reply (`ticket-start.test.ts`, shared-thread cases).
- The Watchdog's `receipt-pending` finding is now `ticket-silent`: an open Ticket with a tracked messenger opening for
  which Pivot has no evidence of its own post in the thread `silentThreadMs` (default 900000) after it opened. The
  `receiptPendingMs` setting is replaced by `silentThreadMs`; a settings file that still names `receiptPendingMs` fails
  validation, and the Watchdog reads Ticket and Thread snapshots rather than Receipts. A confirmed fallback settles
  its own Ticket even when the channel cannot establish post order (`connection-silent.test.ts`,
  `watchdog.e2e.test.ts` E-SILENT).
- A thread read (`read({ kind: "thread" })`) returns `lastMessageAt` (`0` when no post time is recorded) and, when the
  channel can prove it, `lastMessageOrder` (`watchdogs.test.ts` W3).
- While Main answers a Report or a fault note, its `reply` uses a destination from the current input, not an earlier
  turn. A reply elsewhere is refused with `wrong_thread` and nothing is posted (`reply-thread.test.ts`).
- A `progress` Report (heartbeat or note) no longer adds the `latest message from` thread as a reply destination; its
  own and attached threads stay available. A Report that ends or asks can still name it
  (`reply-thread.test.ts` RT4, RT6).
- Main's two ticket-reading tools, `find_tickets` and `read_ticket`, are one tool, `read_tickets`: without a ticket id
  it lists and searches as `find_tickets` did; with one (slug-id or bare id) it reads that ticket as `read_ticket` did.
  Both modes now say what an open ticket's Executor is doing, so Main can tell a ticket that is silent but working from
  one with nothing running: the tool or model call in flight and for how long (`bash "npm test" for 18m`, the turn count
  against the cap), or that no run is in flight and how the last one ended (answered, `turn_limit`, `model_error`,
  `aborted`). An Executor the core cannot observe, such as an external one without an agent profile, reads
  `activity unavailable` instead of "no run yet". The list stays within 6000 characters and an activity value within
  300. A `read({ kind: "ticket" | "tickets" })` caller asks for the same activity with `activity: true`; a read that
  omits it is unchanged (`ticket-activity.test.ts` TA1-TA5 and its external-Executor case, `read-tools.test.ts`
  TL1-TL9).

### Fixed

- Main's answer to a Report or a new Ticket's opening keeps the reply destinations that are still owed through the
  "answer not sent" nudge. A Report and an opening that share a thread are tracked separately, a Report's already
  settled destinations are not carried into a new Ticket's nudge, and replies queued before an update keep a usable
  destination. A send whose outcome is uncertain is rechecked under the thread's send lock before any fallback is
  posted, and only a channel's confirmation counts as a post (#216; `reply-nudge.test.ts`, `reply-thread.test.ts`,
  `ticket-start.test.ts`).

### Tests and verification

- The pre-push hook rejects outgoing commits whose author or committer email is machine-local, without printing the
  address, and skips commits a destination ref already has when an existing ref moves (`scripts/pre-push.test.ts`).
- `verify-pivot` reads the Ticket id from the run's status and checks the thread from the person's opening message,
  instead of extracting an id from an `On it:` line (`.agents/skills/verify-pivot/scripts/ticket-of.test.ts`). The
  live Discord journey counts distinct confirmed replies in the Ticket thread, excluding the fallback; the operator
  checks their content and order (#216; `packages/e2e/live/discord-live.ts`, not run here).

## 0.3.0 — 2026-12-01

### Added

- Main's `deliver` takes an optional `context` (its own reading of what a short or pointing message refers to and
  what the person wants) and an optional `pointsAt` (an earlier message whose text is quoted from its own record, at
  most 2,000 characters). The Executor reads the person's words first, then Main's reading labelled as Main's, with
  the rule that the person's words win and that it asks when the two disagree; live and resumed deliveries alike.
  Nothing is refused without them, and a delivery without them is unchanged. `read_ticket` shows the context Main
  gave (`deliver-context.test.ts` DC1-DC3, `prompt-files.test.ts`).
- When a person answers a Discord message with Discord's reply, Main's trigger card gains an `in reply to:` line
  naming the replied-to message, its author, whether it is Pivot's own, and its text (cut to 300 characters); a
  delivery to an Executor carries the same. A target Discord did not embed is read once; a failed read still delivers
  the message, without the text (`reply-target.test.ts` RT1-RT6, messenger `extension.test.ts` replyTo).
- Use `pivot` to manage a published runtime artifact without a Git checkout. Check for updates without writing files,
  activate releases from downloads or a local folder, roll back to the previous release, verify installed files, or
  uninstall without removing config or state. Version reports runtime minimums without reading config. A failed
  activation restores the prior release and its backed-up state; agent shells cannot change installations
  (`scripts/pivot.test.ts`, `extensions/coding-tools/test/bash.test.ts`).

### Changed

- Release verification and deployment examples use operator-supplied settings instead of a specific installation.

### Fixed

- After Main's conversation is compacted, its summary keeps the Executor's news reports in the digest of what was said;
  before, a `progress` Report sent as a note was left out and only heartbeats showed (#48; `compaction-summary.test.ts`
  CP5).
- A console served on the tailnet at port 443 admits a browser that names it without the port: its Host and Origin
  used to be refused as "not this tailnet authority", which only the `:443` form passed (`server-admit.test.ts`).
- When Main writes an answer as text and never calls `reply`, the person no longer just gets silence: Pivot asks Main
  once more that the answer was not delivered, and Main posts it with `reply` itself. If that also ends without
  `reply`, the host log says `pivot: answer not sent threads=…`. Long runs are checked through their final answer;
  a `progress` heartbeat is not asked about (`reply-nudge.test.ts` RN1-RN6, #109).
- A retry refused because its Executor is full no longer uses an Assignment number or prevents a later retry after a
  slot frees. A start that fails gives back a slot it only reserved (#99; `executor-sessions.test.ts`).
- A Main shell command keeps running as a background job once its record and observer are committed, even when the
  immediate handover to a Ticket or the Ticket lookup fails (#105; `jobs.test.ts`).
- A Watchdog that never finishes starting or stopping no longer holds shutdown or in-process reopen indefinitely.
  Other Watchdogs still stop, and Pivot reports incomplete cleanup. If that prevents hot reload from restoring the
  previous Watchdogs, the supervisor attempts a process swap (#107; `watchdogs.test.ts` W9, `open-loop.test.ts`,
  `extension-reload.test.ts`).
- The in-process Watchdog no longer lets notices whose thread does not exist yet (a notify channel nobody posted in)
  take its per-tick notice budget: five of them ahead of a valid notice held it back on every tick. They are skipped
  without using a slot, and the Watchdog's `tick` health turns `degraded` while any are skipped (`safety.test.ts` T17).
- The Ticket creation entry now tells Main that Pivot sends the start notice in the Ticket thread and not to send
  another one in the request channel (`94-ticket-start-notice.test.ts`, #94).
- A console or script request whose Ticket, job or entry id in the path is not valid percent-encoding
  (`/api/tickets/%E0%A4%A`, `/api/jobs/%ZZ/kill`) is answered 400 `invalid_input` instead of 500 `internal`
  (`server-request.test.ts`, `server-http.test.ts`).
- Closing Pivot waits for each Watchdog to finish stopping (an in-flight tick included) before `close()` and `closed`
  settle, and a session end that fails still stops them (#51; `watchdogs.test.ts` W7, W8).
- `server.maxStreams` holds when follow requests arrive together: two console tabs opened at once against the last free
  slot both got a live stream, because a follow took its slot only after its watch had opened; it now takes the slot
  first and gives it back when the watch fails to open (#46; `46-follow-stream-bound.test.ts`).
- The settings schema setup writes next to `config.json` (`config.schema.json`) accepts `main` and `home`, so an
  editor no longer flags `main.codemode` or `home.channel`, which Pivot itself reads; its root keys now come from the
  loader's own schema (`config-schema.test.ts`).
- A reply holding one character longer than Discord's limit (a letter with thousands of combining marks is one
  character) is delivered in several messages instead of failing after eight attempts: `splitText` cuts such a
  character between code points, so every piece fits (`text.test.ts` G4-G7).
- Removing `executors.builtin.maxTurns` from `config.json` restores the default for new Assignments without restarting
  Pivot (`77-reload-max-turns.test.ts`).
- A failed file-watch registration logs the directory and error and retries once, so a transient failure no longer
  leaves config or prompt changes unnoticed (`78-watch-registration.test.ts`).
- A Main shell command whose handoff to a background job fails no longer leaves Main waiting for a result that never
  comes: a command that ended just before the handoff returns its own output and exit code, and any other refusal stops
  the command and says why. A call that ends before the handoff (an abort, a throw) takes its process and files with it
  instead of leaving them running with no job record (#58; `main-limit.test.ts`). A job's record and the task that
  watches it are now written in one commit; no test fails a write between them, `jobs.test.ts` shows jobs still run.
- A Ticket refused because its Executor already ran `maxSessions` Tickets no longer holds one of those sessions: it
  stays open but never started, so once the running Ticket ends the next one starts, and two refused Tickets no longer
  block each other's retry (#50; `executor-sessions.test.ts`).
- A background job stopped from the page, or by its Ticket ending, is stopped for real even when Pivot dies between
  recording the kill and signalling the process group: the reopened Pivot signals the group again instead of leaving
  the command running under a `killed` record (#47; `jobs.test.ts` JB11).
- A Discord message in a Pivot thread is no longer lost when the lookup of its channel fails for a moment: the thread
  is held behind and caught up from its cursor, so a later message cannot move the cursor past it, and a lookup that
  fails during catch-up no longer skips every channel after it while health reads "caught up" (#54;
  `catch-up.test.ts`).
- Rerunning setup or migrating legacy Executor skills keeps extension entry options such as `enabled: false`,
  `provides`, `description`, and `model` (`79-extension-entry.test.ts`).
- Messages posted while Pivot was down are no longer lost past `catchUpMaxPerThread` in one channel or thread: a
  catch-up that stops at the cap holds that thread behind and reads the rest in another pass about 5 s later, so the
  next live message cannot move the cursor past them, and health reads "behind" until the rest is in (#55;
  `catch-up.test.ts`).
- Setup and migration check a staged config before replacing `config.json`, and back up the previous file so a
  failed write leaves the original intact (`80-settings-write.test.ts`).
- A short answer that failed to post (a "Done.") is posted on retry instead of being marked sent because another of
  Pivot's messages in the thread had the same words: the in-doubt lookup matches a message to its Receipt by the nonce
  it was posted with whenever this process saw it (#56; `send-retry.test.ts`). A message posted before a restart is
  still matched by its text alone.
- An answer whose first attempt may have posted is no longer sent twice when a later retry's history lookup fails:
  the next retry still looks back to the first attempt, instead of to the failed one, both after a restart (where it
  missed the earlier post) and in a running process (where the messenger trusted a nonce older than its 120 s window)
  (#57; `recovery-outbox.test.ts`).
- Main's shell captures at most 50 KiB per command, including after handoff. It marks cut output without stopping
  the command, and completed jobs read only the final 4,000 bytes of the captured output (#59;
  `59-main-shell-output.test.ts`, `59-job-output-tail.test.ts`).
- A deployment pause that arrives during the supervisor's checks stops new reloads and swaps; a replacement that is
  still preparing is discarded without releasing the serving process (#90; `supervisor.test.ts`).
- A replacement that exits before taking over is never promoted; if the old process has already begun releasing the
  database, the supervisor starts a fresh process after release (#91; `supervisor.test.ts`).
- Stopping the supervisor also terminates any replacement still preparing and waits for it to exit (#92;
  `supervisor.test.ts`).
- Migrating built-in Executor skills and the legacy `plugins` key together keeps every extension entry in its
  original order and merges skills settings without replacing values already set (#98; `migrate.test.ts`).
- Setup refuses to overwrite `config.json` when it has changed while setup was running and asks the person to
  retry (#103; `80-settings-write.test.ts`, `settings-file.test.ts`).
- Saving through a `config.json` symlink reloads the settings even when the target is in another directory; hot
  reload also follows the link when it is pointed elsewhere (#104; `hot-reload.test.ts`).
- Setup keeps entry options when reconfiguring the same package, but resets `provides`, `description`, and `model`
  when replacing the package so it starts with its own attach points (#106; `79-extension-entry.test.ts`).
- Retrying a Discord reply after the nonce window no longer sends a duplicate when the original is beyond the
  catch-up limit; recovery reads until every chunk is found or it reaches the end of history (#100; `send-retry.test.ts`).
- A background descendant of a Main shell command can still write to inherited output after Main returns. The
  collector drains and discards that output without delaying the result or growing the capture (#101;
  `59-main-shell-output.test.ts`).
- A console follow that disconnects while its watch is opening stops the watch and frees its stream slot as soon as
  the open settles (#102; `46-follow-stream-bound.test.ts`).

### Changed

- A release is checked against its own tag, not the working tree: `npm run check:release -- --tag v<x.y.z>`
  (`scripts/check-release.ts`) asserts the tag is `v<x.y.z>`, every `package.json` at the tag says that version, every
  `@pivot/*` pin names it, `CHANGELOG.md` at the tag carries `## <x.y.z> — <date>`, and the sections released before it
  are unchanged; `.github/workflows/release.yml` runs it, then `npm run check` at `PIVOT_KILL_SET=all`, on every tag push.
- A section of `CHANGELOG.md` that a release already published cannot change: `npm run check:changelog`
  (`scripts/check-changelog.ts`) compares every released section with the newest tag's copy character for character, and
  with `--base <ref>` also every released section the base branch carries, which holds a section recorded after its tag
  (`## 0.2.0`, #96). `.github/workflows/changelog.yml` runs it against the pull request's base on any change to the file,
  which `check.yml` skips as a markdown-only change.
- A tag is lightweight and its commit subject is `Release v<x.y.z>`; a CHANGELOG heading is `## <x.y.z> — <YYYY-MM-DD>`
  (em dash). Both are written down in the `release-tag` skill and checked, where before they were prose — and the two
  released tags disagree with the first rule (`v0.1.0` is annotated, `v0.2.0` was cut from an ordinary commit), which the
  check reports as a note rather than a failure because neither can be renamed.
- `node scripts/release-notes.ts --tag v<x.y.z>` prints one release's notes from the tag's own `CHANGELOG.md` (`--body`
  drops the heading, `--out FILE` writes them), so the announcement a person reads is the section the release published
  rather than a second text that drifts from it.
- A changelog section recorded after its tag (`## 0.2.0`) can give up lines its tag never carried, moved to
  `## Unreleased` or the release being prepared; any other edit to it still fails. `release-changelog.mjs` takes
  `--base <ref>` to compare such a section with the base branch's record, as `check-changelog.ts --base` does
  (`release-changelog.test.ts`, `check-changelog.test.ts`).

### Tests and verification

- The release gates are tested both ways on throwaway git repositories with real tags: unchanged passes, a line added
  under a released heading fails, a deleted section fails, a reordered pair fails, a duplicate version fails, a heading in
  another form fails, a tag whose tree says `0.0.0` fails, a stale `@pivot/*` pin fails, a tag with no section for its own
  version fails, and a line merged under a section recorded after its tag fails with `--base`. A missing explicit
  `--tag` exits 1, while automatic selection without any release tags exits 2. The bump tests also check that
  `--root-only` leaves pins and the lockfile untouched and that a failed npm check does not write the manifest.

## 0.2.0 — 2026-11-30

### Added

- A Ticket's thread is named in the person's own language, and its id keeps a readable English slug that Main passes
  as `create_ticket`'s `slug` (`로그인 폼 버그 수정` → `login-bug-<id>`); a title with no English and no slug shows the bare
  id as before (`74b0e72`; verified live).
- An Executor can send news mid-work through `progress`'s `note` field (the brief's premise is wrong, a partial
  result is usable, the work will take far longer, a risky step is next). It reaches the Ticket's thread at once through
  Main, never counts as the result, and is bounded to 12 per period and 600 characters (`935227a`; verified live).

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
  written name, `"UTC"` included, still wins; state, logs and JSON stay UTC (`f46d33e`).
- The page folds a run of steps to one line that still names its counts, its first error and its newest thought; one
  click on that line opens it to one row per step and the next shuts it. Main starts shut, an Executor open; cards and
  thoughts open on their own and stay open while the run streams. The three-level control and the `f` key are gone
  (`7264bdf`; verified live).

### Fixed

- A request that arrives while the supervisor swaps generations is answered by the next generation instead of being
  reset ("socket hang up"): the proxy sends it again when the departing generation closed it unanswered (`3371fde`;
  `proxy.test.ts`, the swap e2e 0 of 48 failed against 5 of 48 before).
- Stopping the supervisor while it is still starting removes the tailnet's Serve mapping instead of leaving it
  published (`5934e6a`; `supervisor-tailnet.test.ts`).
- `npm run migrate -w @pivot/host`: a home with no `agent/` migrates instead of stopping on ENOENT, and running the
  printed undo lines puts the old home back, the Executors' prompt file in the directory it came from and no `agent/`
  the migration made (`66c9e2b`, `8440aaf`; `migrate.test.ts`).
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
  write the file through one queue, so changes made together never undo each other (`3e45f8c`; verified live).
- Model requests record `pi.ai.request` spans and the `pi.ai.tokens` and `pi.ai.cost` metrics again; they had stopped
  on 2026-11-10 when the host started handing Durable pi-coding-agent's `ModelRuntime` (`690dd80`; verified live).

### Tests and verification

- The display zone is tested on every surface that shows a time: `read_health`, `npm run status`, Watchdog notices and
  the settings schema (`bdc525a`).
- The verify-pivot recipes expect `reply`-only answers (no `pivot.main-answer` span), answers split at 1,900 characters
  and Receipts that end `failed`; verify-ticket-periods is synced to `b0c3477` and states its real run time (`7dc794d`).
  The restart-recovery and follow-up journeys passed in live verification.
- Delivery issue 02's acceptance 6, a send Discord refuses, was verified live (`aadea3b`).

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
