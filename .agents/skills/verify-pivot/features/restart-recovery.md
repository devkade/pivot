# Pivot dies mid-work and comes back

When Pivot's process dies while a Ticket is working, launchd restarts it. Recovery continues the Ticket from its Durable checkpoint and catches up on messages posted while it was down. The person sees Main's start line and one result, with nothing repeated.

## Sub-features

- `recover-ticket` finishes an open Ticket after a crash, without a second start line.
- `recover-catchup` handles a message posted while Pivot was down after the restart.
- `recover-outbox` sends a post that was committed but not sent before the crash exactly once.

## How to get to it (user POV)

- The person does nothing different: Pivot goes away for a while and then continues.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. `crash.sh` and `launch.sh --restart` stand in for launchd's restart (the verify host is not a LaunchAgent).

- **Start slow work.** Run `MID=$($S/say.sh "Run 'sleep 60' in the shell, then write done.txt containing done.")`, `TICKET=$($S/ticket-id.sh "$MID")`, and `START_ID=$($S/wait-for.sh "$MID" . | jq -er '.id')` to capture Main's start post.
- **Crash.** Run `$S/crash.sh`. The host is SIGKILLed and the state is kept.
- **Talk while down.** Run `C1=$($S/say.sh "Write other.txt containing other.")`. No 👀 reaction appears yet.
- **Restart.** Run `$S/launch.sh --restart` and `$S/doctor.sh`.
- **Both finish.** Run `$S/wait-ticket.sh "$MID" "$TICKET" "$START_ID" --timeout 1800`. For the caught-up request, run `T2=$($S/ticket-id.sh "$C1" --timeout 300)`, `START2_ID=$($S/wait-for.sh "$C1" . | jq -er '.id')`, and `$S/wait-ticket.sh "$C1" "$T2" "$START2_ID"`. Verify both results in the transcripts: a note newer than the start can still be returned.
- **Proof.** Run `$S/transcript.sh "$MID" recovery-1`, `$S/transcript.sh "$C1" recovery-2` and `$S/spans.sh`, then `$S/stop.sh`.
  - Each thread has Main's start line once and one result, and no `ticket <id> opened:` line.
  - `spans.txt` has a `pivot.recovery` span after the restart with `"assignments"` ≥ 1, and `pivot.ticket` `"outcome":"completed"` for both tickets. `assignments` counts only a Ticket whose Executor had started: a crash in the first seconds after the start can give `0`, so wait about 10 s after Main's start line before `crash.sh`.
  - The caught-up request has a thread with Main's start line. If Main answers directly without starting a Ticket, the drive did not exercise catch-up for a Ticket; that is not a Recovery bug.
  - `evidence/work/<TICKET>/done.txt` and the second ticket's `other.txt` exist.
  - `host.log` shows `--- crash`, `--- restart`, then `pivot: open (attempt 1)`.

## Gotchas

- `crash.sh` kills only the host. An Executor shell command it started (`sleep`) may outlive it as an orphan. Check `pgrep -f "sleep 60"` before reporting, and kill only the pid you can tie to this run.
- `stop.sh` removes the state. Use `crash.sh` for this feature, and `stop.sh` only at the very end.
- Catch-up reads at most `extensions.<messenger>.settings.catchUpMaxPerThread` messages per channel in one pass (default 500). A channel that hits the cap stays behind (health `catch-up` reads `1 thread(s) behind`) and is read again in another pass about 5 s later, so a long backlog arrives in order over several passes. Thread cursors are recovered for the 50 most recent threads, and a cursor quiet for 14 days is dropped. A message older than those is not caught up.
- A caught-up Ticket may take many minutes. Check the stage before treating a result timeout as lost work.
- `packages/e2e/test/recovery/*.kill.test.ts` covers the kill points with real processes and a fake Discord, and `packages/core/test/recovery/` is the in-process crash and Recovery layer (`pnpm run check:changed --base <ref>` selects it when the Ticket period can have changed). This recipe checks that the real gateway, SQLite file and provider survive one crash.
