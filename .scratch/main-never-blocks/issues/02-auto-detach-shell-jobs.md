# Shell commands detach into background shell jobs; Main's go to a Ticket

Status: needs-triage
Type: task
Blocked by: 01

## What

In `@pivot/coding-tools`' `bash` (`extensions/coding-tools/src/index.ts`), a call no longer has to wait for its
command to end.

**Every command** starts in its own process group with stdout and stderr to a file and its exit code written to a
file (see "Files and restart"); the call reads the file for live output. A command that ends first returns as today
and its files are deleted at once: no job, no record. Cost: about 0.3 ms per command (2.3 ms against 2.0 ms piped,
100 runs of `echo hi`, Node 26, 2026-11-16).

The call stops waiting at the first of:

1. the command ends: an ordinary result;
2. a Trigger or Report queues in the conversation's `InboxDoc` (B): the command becomes a background shell job `j<n>`
   and the call returns at once with the output so far and "job j<n> continues in the background";
3. the command reaches the threshold (A), counted from its start: **30 seconds** by default (the owner, 2026-11-16).

What happens at the threshold depends on whose command it is:

- **Main.** The job is handed to a new Ticket automatically, with no decision by Main (the owner, 2026-11-16). Main
  owns a job for at most the threshold: a job detached earlier by B that ends before it reports
  `[job j<n> finished]` to Main; one that reaches it goes to the Ticket. A quick check finishes under 30 s and never
  becomes a Ticket; anything longer is work, and work belongs in a Ticket.
- **Executor.** The job stays with the Ticket in the background and its end comes back to that Executor as a
  message. The Ticket is already the owner, so there is nothing to hand over.

A `job` tool reads a job's output (`output`) and stops it (`kill`), for Main and the Executor.

### The automatic Ticket

- **Brief**, assembled without Main: the person's message Main was answering (verbatim), the command, the path of
  its output so far, and "job j<n> runs this command and its result arrives as a message; do not run it again".
- **Thread**: the thread of the person's message Main's run was answering; with several in the run, the latest.
  A run answering an Executor's Report has no person's message: the job goes to that Report's Ticket thread.
  (Proposed defaults, 2026-11-16; revisit if verify-pivot shows a wrong thread.)
- **Start notice**: Pivot posts it as for any `create_ticket`, so the person sees the work became a Ticket.
- **Handing over** moves the job record and its waiting task under the Ticket's task; the process is untouched
  (01, points 1 and 2).

### Settings

The threshold is a duration, which `AGENTS.md` allows for a threshold a person thinks of in wall-clock terms: one
setting per role on the `tool-bash` entry with the unit in its name (`detachAfterSeconds`, Main and Executor both
default 30), its default in the schema description and a row in `docs/environments.md`, read through the injected
clock. A setting that is off leaves today's tool byte for byte, with a test that says so.

### Prompt text

Main and the Executor (`packages/core/prompts/`, hash-pinned, appended only): results arrive by themselves; do not
poll or sleep; a command that turns into a Ticket is announced by Pivot, so do not announce it again.

## Seen and cleaned up (the owner, 2026-11-16)

A detached job nobody can see is a leak, so a job is a record and every job has an owner and an end:

- **Record.** In `pivot.sqlite` (spec, "one process, one storage"), a conversation-scoped document per job: id,
  command, pid, process start time, owner (Main or the Ticket's Executor conversation), started, state (`running`,
  `finished`, `killed`, `lost`), exit code, output path and size.
- **Seen.** The page lists a conversation's running jobs with their output tail and a kill button (beside 04's cancel
  and abort); `npm run status` prints running jobs per owner; the extension's Health entry says how many run and the
  oldest's age; `read_ticket` and the Watchdog can read them.
- **Ended by its owner.** Main owns a job for at most the threshold (see What). A Ticket that ends (ready, dropped,
  failed, stopped) kills its jobs; a job meant to outlive its report (DeepSeek's review server) needs an explicit
  `keep`.
- **Bounded.** At most a count of running jobs per conversation (a detach past it falls back to the tripwire, 03); the
  output file is capped in size and deleted with the job record after a retention count.

## Files and restart

- **Where.** `$TMPDIR/pivot-<instance>/jobs/<id>.out` and `<id>.exit` (the owner, 2026-11-16). `<instance>` keeps
  prod and dev apart, since both run as the same user and share `$TMPDIR`. The OS clears the temp directory at
  reboot, which also ends every job; Pivot still deletes a job's files when it drops the record.
- **Why files.** A command whose stdout is a pipe to Pivot (what `env.exec` does today) dies at its next write once
  Pivot is gone; one writing to a file in its own group outlives a supervisor `SIGKILL` and a `launchctl bootout`
  (`spike/reattach.sh`). So the tool no longer goes through `env.exec` and no longer relies on
  `NodeExecutionEnv.cleanup` to kill children.
- **Restart.** The job's waiting task is not `abandonOnRestart`. After a restart it checks the record's pid and start
  time (ruling out a reused pid), keeps reading the output file, waits for the exit file, then delivers to the owner.
  No group and no exit file: `lost`. A group whose owner has ended: killed (Ultimate `lib/process-group.ts`
  `sweepPidFiles` is the model).

## Open

- Whether a job's end may wake an Executor whose run ended `idle`, against the Ticket period
  (`verify-ticket-periods`).
- Pid reuse within the same second as the recorded start time is not ruled out by `ps -o lstart` (second
  resolution); untested.

## Done when

Faux tests: a command under 30 s returns as today and leaves no files; Main's command past 30 s becomes a Ticket whose
Executor receives `[job j<n> finished]`; a Trigger queued during Main's command detaches it at once and Main answers
it; an Executor's command past 30 s comes back to the same Executor; a job survives a Harness reopen and is delivered.
A `verify-pivot` journey: today's case (Main runs a long `find`, a second message arrives) ends with the second message
answered at once and the `find` finishing inside a Ticket.
