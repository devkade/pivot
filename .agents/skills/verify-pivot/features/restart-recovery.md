# Pivot dies mid-work and comes back

When Pivot's process dies while a Ticket is working, launchd restarts it. Recovery continues the Ticket from its Durable checkpoint and catches up on messages posted while it was down. The person sees one start line and one result, with nothing repeated.

## Sub-features

- `recover-ticket` finishes an open Ticket after a crash, without a second start line.
- `recover-catchup` handles a message posted while Pivot was down after the restart.
- `recover-outbox` sends a post that was committed but not sent before the crash exactly once.

## How to get to it (user POV)

- The person does nothing different: Pivot goes away for a while and then continues.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. `crash.sh` and `launch.sh --restart` stand in for launchd's restart (the verify host is not a LaunchAgent).

- **Start slow work.** Run `MID=$($S/say.sh "Run 'sleep 60' in the shell, then write done.txt containing done.")`, wait for the thread's first post (Main's start line), then run `TICKET=$($S/ticket-for.sh "$MID" --timeout 180)`.
- **Crash.** Run `$S/crash.sh`. The host is SIGKILLed and the state is kept.
- **Talk while down.** Run `C1=$($S/say.sh "Write other.txt containing other.")`. No 👀 reaction appears yet.
- **Restart.** Run `$S/launch.sh --restart` and `$S/doctor.sh`.
- **Both finish.** Run `$S/wait-ticket.sh "$MID" "$TICKET" "$MID" --timeout 1800` for the first Ticket's result: a plain `wait-for.sh . --after "$MID"` returns the first post, and run `20261113-032205` had Main's "60s sleep running now." there before the crash. Run `$S/wait-for.sh "$C1" . --timeout 300` for the caught-up request's first post, then `TICKET2=$($S/ticket-for.sh "$C1")` and `wait-ticket.sh "$C1" "$TICKET2" "$C1"`.
- **Proof.** Run `$S/transcript.sh "$MID" recovery-1`, `$S/transcript.sh "$C1" recovery-2` and `$S/spans.sh`, then `$S/stop.sh`.
  - Each thread has exactly one start line and one result, and no `ticket <id> opened:` fallback line.
  - `spans.txt` has a `pivot.recovery` span after the restart with `"assignments"` ≥ 1, and `pivot.ticket` `"outcome":"completed"` for both tickets. `assignments` counts only a Ticket whose Executor had started: a crash in the first seconds after Main's start line can give `0`, so wait about 10 s after it before `crash.sh`.
  - The caught-up request has a Ticket: Main holds the coding tools too and could answer "write other.txt" itself, with no Ticket (a `reply` for `C1`, one `pivot.outbox.send` with `messageId` `r_...`, no `open:` Receipt and no `pivot.ticket` span; there is no `pivot.main-answer` span since `8caa427`). That is a failed drive of this feature, not a recovery bug.
  - `evidence/work/<TICKET>/done.txt` and the second ticket's `other.txt` exist.
  - `host.log` shows `--- crash`, `--- restart`, then `pivot: open (attempt 1)`.

## Gotchas

- `crash.sh` kills only the host. An Executor shell command it started (`sleep`) may outlive it as an orphan. Check `pgrep -f "sleep 60"` before reporting, and kill only the pid you can tie to this run.
- `stop.sh` removes the state. Use `crash.sh` for this feature, and `stop.sh` only at the very end.
- Catch-up reads at most `extensions.<messenger>.settings.catchUpMaxPerThread` messages per channel (default 500) and does not reschedule itself when it hits that cap; thread cursors are recovered for the 50 most recent threads, and a cursor quiet for 14 days is dropped. A message older than those is not caught up.
- A caught-up Ticket runs on the running model, and a weak or slow model can take many minutes: in run `20261110-101705` the caught-up request took about 28 minutes, so the 600 s waits timed out twice while the Executor was still working. Wait in steps (or with 1800 s) and check `status` before calling it lost.
- `packages/e2e/test/recovery/*.kill.test.ts` covers the kill points with real processes and a fake Discord, and `packages/core/test/recovery/` is the in-process crash and Recovery layer (`npm run check:changed` selects it when the Ticket period can have changed). This recipe checks that the real gateway, SQLite file and provider survive one crash.
