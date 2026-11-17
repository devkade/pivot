# Shell commands detach into background jobs (A + B)

Status: needs-triage
Type: task
Blocked by: 01

## What

In `@pivot/coding-tools`' `bash` (`extensions/coding-tools/src/index.ts`), replace the waiting call with one that can
hand its running process over:

- Run through `env.exec()` with a context the tool owns. Wait for the first of: the process ends (an ordinary result,
  as today), N seconds pass (A), or a Trigger or Report queues in the conversation's `InboxDoc` (B).
- On A or B, register the process as job `j<n>`, start a background task that awaits it, and return the output so far
  with "job j<n> continues in the background; its result arrives as a message". The task submits
  `[job j<n> finished] exit <code>` plus the output tail (the full output path when spilled) with
  `whenBusy: "followUp"`.
- A `job` tool: `output` (tail of a job's output) and `kill`. The Executor gets it too.
- N is a count of seconds in the entry's settings, default in the schema description, a row in
  `docs/environments.md`. Main and an Executor may differ (DeepSeek: 5 s for both; its subagents 60 s).
- Prompt text for Main and the Executor (`packages/core/prompts/`, hash-pinned): results arrive by themselves, do not
  poll or sleep, end the turn when nothing else is to do.

## Seen and cleaned up (the owner, 2026-11-16)

A detached job nobody can see is a leak. In the spike (`01`) a job lived only in an in-memory map: the transcript
showed "job j1 continues" and later "[job j1 finished]", and nothing showed it in between. So a job is a record, not
a map entry, and every job has an owner and an end:

- **Record.** In `pivot.sqlite` (spec, "one process, one storage"): a conversation-scoped document per job: id, command, pid and process group, owner (Main or the
  Ticket's Executor conversation), started, state (`running`, `finished`, `killed`, `lost`), exit code, output file
  and its size. It survives a restart, so the abort handler can kill an orphaned group (01, point 5).
- **Seen.** The page lists a conversation's running jobs with their output tail and a kill button (beside 04's
  cancel and abort); `npm run status` prints running jobs per owner; the extension's Health entry says how many run
  and the oldest's age; `read_ticket` and the Watchdog can read them.
- **Ended by its owner.** A Ticket that ends (ready, dropped, failed, stopped) kills its jobs; DeepSeek keeps a
  shell job only to show a person something (a review server), which here needs an explicit `keep` on the job.
  Pivot shutting down kills every job's process group; a restart reports `lost` and kills what is left.
- **Bounded.** At most a count of running jobs per conversation (a new detach past it falls back to the tripwire,
  03); the output file is capped in size and deleted with the job record after a retention count.
- **Main's jobs end with Main's turn.** A job Main detached is handed to a Ticket with `create_ticket` adopting it,
  or killed when the turn ends (spec). No lifetime cap is needed for Main; an Executor's jobs end with its Ticket.
- **Handing over** moves the job record and its waiting task under the Ticket's task; the Executor's first input
  names the job (command, age, output path) and says its result arrives as a message, so it does not run it again.
- **Where the files live.** Under the temp directory, not Pivot's state: `$TMPDIR/pivot-<instance>/jobs/<id>.out`
  and `<id>.exit` (the owner, 2026-11-16). `<instance>` keeps prod and dev apart, since both run as the same user
  and share `$TMPDIR`. `pivot.sqlite` holds only the job record (pid, start time, paths, owner, state). The OS clears
  the temp directory at reboot, which also ends every job, so nothing outlives what it describes; Pivot still deletes
  a job's files when it drops the record. Durable's own bash already spills full output there (`mkdtemp(tmpdir())`).
- **Restart.** Every command starts in its own process group with stdout and stderr to a file and its exit code
  written to a file (spec, "one process, one storage"; `spike/reattach.sh`). The job's waiting task is not
  `abandonOnRestart`: after a restart it checks the record's pid and start time, keeps reading the output file and
  waits for the exit file, then delivers to the owner. No group and no exit file: `lost`. Owner ended: kill the group.
  The shell tool therefore no longer goes through `env.exec` (its piped stdout dies with Pivot) and stops relying on
  `NodeExecutionEnv.cleanup` killing children.

## Open

- Whether a job's end wakes an Executor's conversation or only Main's needs a check against the Ticket period
  (a run that ended with `idle` while a job runs).
- A setting that is off must leave today's tool byte for byte (rule in `AGENTS.md`).

## Done when

A faux test where a command outlives N: the call returns within N, the process keeps running, the finished message
reaches the conversation; a second where a queued Trigger detaches the call at once; a `verify-pivot` journey where
Main answers a second message while its first command still runs.
