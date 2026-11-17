# Main never blocks on a tool call

Term used below: a **background shell job** ("job" for short) is a command run through the `bash` tool that is still
running after its tool call returned. An ordinary `bash` call that finishes before returning is not a job. Tickets,
other tools and codemode scripts are not jobs (a `bash` call inside a script is treated like any other).

The overview promises "Main Session turns that never block" (`docs/architecture/overview.md`, 24/7 basics). Nothing
holds it today: one shell command that does not return holds Main, and every Trigger and Report queues behind it.

## What happened (pivot-dev, 2026-11-16)

- A person asked Main (conversation 1, trigger `discord:1571783383967862825`, 16:06) to check how Ultimate's Executor
  reports to its main agent. Main's first tool call was
  `find /Users/devkade -maxdepth 4 -type d -iname '*ultimate*' ...` (pid 42595). It sat in a directory read on
  `/Users/devkade` for more than 10 minutes and never returned.
- Six inputs queued behind it (`submissions` with `status = 'queued'`): the person's next message ("테스트. 답변 바로
  전달해주세요", `relay:8f60926a8b7958ff`) and four Executor Reports (`report:3b757ca961c76ef8:2`, `:3`,
  `report:43d2f17d83e5d1df:1000002`, `report:6a2116cc486856c5:3`, `report:3be24d9bb78884ab:1`). The Executors had
  reported; Main could not take the Reports in. The person read this as "an Executor only reports when it is done".
  It can report mid-work (`progress`, `report` with state `progress`); the Reports were stuck in Main's queue.
- Unblocked by hand by killing the `find`. Main at once ran `find ~ -maxdepth 6 ...` (pid 61555), which hung the same
  way and was killed too. After that the queue drained (6 → 1) and Main created a Ticket and relayed the Reports.
- The same `find /Users/devkade` hang held a prod Executor (Ticket `4246d9e0390053b6`, pid 29877) for over 30 minutes.

## Why nothing helps today

- The bash tool has no default timeout (`createBashTool`: `timeout` is optional, no default).
- Triggers (`packages/core/src/receive.ts:191`) and Reports (`packages/core/src/report.ts:117`) are submitted with
  `whenBusy: "followUp"`, so they wait for the run to end. `steer` would not help: a steer is placed only after the
  current tool round, so a tool that never returns holds it as well (Ultimate says the same, `lib/steer.ts:5-7`).
- No route stops Main: the host server has no abort, and `Conversation.abort()` would withdraw the queued inputs
  (`pi-durable` `harness/types.d.ts:793`), losing the person's messages and the Reports.
- The owner wants `bash` in Main (`.scratch/agent-entries/spec.md` item 4), so taking it away is not the answer.

## How others do it

- DeepSeek super-agent: a foreground shell command moves to a background job after 5 s and its end wakes the session
  as a new message; Main has a `noWait` guard that refuses `sleep`, a timeout over 30 s and a job wait over 5 s
  (`.re0/research/agent-systems/deepseek-super-agent/code-reading.md:58-60`).
- Ultimate (`/tmp/ultimate-src`, `cba8151`): no background jobs. A 600 s default tripwire
  (`extensions/coding-tools/server.ts:37`), `interruptible: true` cancels a command when a steer queues
  (`server.ts:118-170`), a per-call cancel button (`CancelAction`), and `/abort` that aborts the conversation's own
  non-background tasks instead of `Conversation.abort()`, so queued follow-ups stay (`server/api.ts:670`).
  Branch → @ultimate: `note` (a passive write that starts no run), `message` (follow-up, or steer), `notify`.

## Decision (the owner, 2026-11-16)

A + B with E as the safety net, plus a way to stop Main from the page:

- **A, auto-detach.** A shell command still running after N seconds is handed, as the same running process, to a
  background task owned by the calling conversation; the call returns at once ("job j1 continues in the background").
  When the process ends, the task submits `[job j1 finished] exit … / output tail` to the conversation. A `job` tool
  reads a job's output or kills it. No kill-and-rerun.
- **B, detach on arrival.** While a command runs, a Trigger or Report queuing for the conversation detaches it the same
  way at once, without waiting for N.
- **E, tripwire and guard.** A default timeout and, in Main, refusal of `sleep` and of long explicit timeouts.
- **Stop from the page.** Cancel one tool call, or abort Main's current run, both keeping the queue.

Not chosen: a Main subagent (a Ticket already is Main's background unit); a Watchdog that aborts Main (last resort).
Handing a job to a Ticket is part of 02: it is how Main's jobs end.

## Decision: one process, one storage (the owner, 2026-11-16)

Weighed and set aside: Executors in their own Chord child hosts with their own Durable storage (as p2 does, one
worker and one `store.sqlite` per session, `earendil-works/pi` `apps/p2/src/hosts/session-workers.ts`), and a
detached job host outside Pivot (p2's terminal host). Both split what is one today (`pivot.sqlite`, one Harness) for a
gain this problem does not need. So:

- Jobs are started by Pivot and recorded in `pivot.sqlite`, but they do not hang on Pivot: each runs in its own
  process group with its output in a file and its exit code written to a file. A Pivot crash, swap or deploy leaves
  it running; the next Pivot re-adopts it from its record (pid plus start time to rule out reuse, then the output file
  and the exit file) and delivers its result to its owner. Only a job whose group is gone without an exit file is
  `lost`. A job whose owner ended is killed (Ultimate's `lib/process-group.ts` `sweepPidFiles` is the model).
  - Why files: a command whose stdout is a pipe to Pivot (what `env.exec` does today) dies at its next write once
    Pivot is gone. `spike/reattach.sh`, 2026-11-16: after a supervisor-style `SIGKILL` of the parent and after a
    `launchctl bootout` of a launchd agent, the piped job was dead within 1 s; the file job lived, wrote all 12
    lines and its exit code 0. The supervisor kills by pid (`packages/host/src/supervisor.ts:250-274`) and launchd
    only the agent's own process group (no `AbandonProcessGroup` in `ai.pivot.bot.plist`), so a job in its own group
    survives both.
  - So the shell tool must start every command this way, not only the ones that end up detached: whether a command
    will be detached is known only after it started. It shows live output by reading the file.
- Handing a job from Main to a Ticket is a change of owner inside one process: the job record and its waiting task
  move under the Ticket's task; the process is untouched (01, points 1 and 2).
- Main owns a job for at most 30 seconds from the command's start (the owner, 2026-11-16): a command still running
  then is handed to a new Ticket automatically, with a brief built from the person's message and the command; one
  that ends sooner reports to Main. Main decides nothing about it. This is the end Main's jobs lacked.
- External Executors keep the existing `ExecutorExtension` interface; how one reaches Pivot from another process is
  decided when the first one is built, not here.

## When to split after all

Revisit Executors in their own processes (and storage) only when one of these happens; none holds on 2026-11-16:

1. One Ticket takes Pivot down (memory, crash loop) and with it Main and the other Tickets: crash isolation is then
   worth a process per Ticket, as p2's session workers.
2. An external Executor (Claude Code, Codex) is added: it has its own process and state anyway, so the path from
   another process to Pivot is decided then; the built-in Executor need not move with it.
3. `pivot.sqlite` cannot keep up (size or write contention). pivot-dev is 52 MB, about 32 MB of it Executor
   transcripts (9 973 entries in 38 conversations, against 1 110 entries and 1 MB for Main): a retention rule for
   ended Tickets' transcripts comes before a split.

Restarts are frequent, which is why job re-adoption matters: prod opened 55 times in 12 days, 24 on 2026-11-12
(`~/.pivot/bot/state/logs/pivot.out.log`, `pivot: open` lines). With re-adoption a restart costs a few seconds of
silence and a retried model request; Durable already resumes the agents' own work.

## Issues

`issues/01` verifies the mechanisms before any code; 02-04 build on it.
