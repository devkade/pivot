#!/usr/bin/env bash
# Tells whether the model still describes the code.  It does two things:
#   1. every model guard (a TRUE constant in base.cfg) must still be found in the code line it was copied from;
#   2. it lists covered files that changed since the sync commit recorded in the skill.
# Exit 0: no anchor is missing and no covered file changed.  Exit 1: look at the output, then decide (see the skill).
set -euo pipefail
cd "$(dirname "$0")/../.."
SKILL=.agents/skills/verify-ticket-periods/SKILL.md
SYNC="$(sed -n 's/^Sync commit: `\([0-9a-f]\{7,40\}\)`.*/\1/p' "$SKILL" | head -1)"
[ -n "$SYNC" ] || { echo "no 'Sync commit:' line in $SKILL" >&2; exit 2; }

COVERED="packages/core/src/ticket-task.ts packages/core/src/settle-signal.ts packages/core/src/migrate-latch.ts packages/core/src/report.ts packages/core/src/deliver.ts packages/core/src/stop.ts packages/core/src/recovery.ts packages/core/src/assignment.ts packages/core/src/executor-sessions.ts packages/core/src/ticket-lookup.ts packages/core/src/runtime.ts"
STATUS=0

# anchor FLAG FILE COUNT 'fixed text'   the text must occur at least COUNT times in FILE
anchor() {
  local flag="$1" file="$2" count="$3" text="$4" found
  found="$(grep -F -c -- "$text" "$file" || true)"
  if [ "$found" -ge "$count" ]; then printf '  ok       %-34s %s\n' "$flag" "$file"
  else printf '  MISSING  %-34s %s: expected %s x  %s\n' "$flag" "$file" "$count" "$text"; STATUS=1; fi
}

echo "Guards the model copied from the code (flag = the constant that removes it):"
anchor StartCommitChecksStop          packages/core/src/ticket-task.ts 1 'if (state.stopping === true) {'
anchor StartAssignChecksStop          packages/core/src/assignment.ts  2 'if (await startBlocked(runtime, input.ticketId))'
anchor ReportChecksStopping           packages/core/src/report.ts      1 'if (state.stopping === true) return { kind: "ignored", stage: "stopped" };'
anchor ReportNeedsStartCommit         packages/core/src/report.ts      1 'if (checkpoint?.phase !== "settle") return { kind: "ignored", stage: "open" };'
anchor "ReportCommit needs no result"  packages/core/src/report.ts      1 'if (recorded !== null) return { kind: "ignored", stage: endedStage(recorded.state ?? "ready"), settle };'
anchor DeliverChecksStopping          packages/core/src/deliver.ts     1 'if (state?.stopping === true) throw new CoreError("ticket_stopped"'
anchor DriveChecksStop                packages/core/src/deliver.ts     1 'if (state?.stopping === true || state?.holdsSession === false) return;'
anchor UseLock                        packages/core/src/deliver.ts     1 'const work = rt.lock(ticketId, async () => {'
anchor UseLock                        packages/core/src/stop.ts        1 'await rt.lock(ticketId, async (): Promise<StopResult> => {'
anchor UseLock                        packages/core/src/recovery.ts    2 'rt.lock(input.ticketId'
anchor UseLock                        packages/core/src/runtime.ts     1 'lock(key, body) {'
anchor StopSealsLaneAtIntent          packages/core/src/stop.ts        1 'if (lane !== null) await configure(tx, lane as ConversationId, { model: null });'
anchor StopConverges                  packages/core/src/stop.ts        1 'await converge(rt, target);'
anchor RecoverySignalsSettle           packages/core/src/recovery.ts    1 'await rt.harness.signal(record.id as TaskId, TicketSettled, settleKeyOf(record.id), {}, CTX);'
anchor "Report signals the settle"      packages/core/src/report.ts      1 'await rt.harness.signal(committed.settle as TaskId, TicketSettled, settleKeyOf(committed.settle), {}, CTX);'
anchor "start phase sleeps on the key" packages/core/src/ticket-task.ts 1 'signals: [TicketSettled.key(settleKeyOf(task.id))],'
anchor "one key per period"           packages/core/src/settle-signal.ts 1 'export const settleKeyOf = (taskId: number): string => `settle:${taskId}`;'
anchor "start phase has no rt.lock"   packages/core/src/ticket-task.ts 1 'await startAssignment(runtime, input, made.lane,'

echo
echo "Finding F2 fixed (1bc5aee): the stop flag is read again, with no await between it and executor.start"
anchor StartRechecksStop               packages/core/src/assignment.ts  1 'no await before calling `executor.start`'

echo
echo "Covered files changed since the sync commit $SYNC:"
# A rebase merge rewrites every SHA on the branch, so the recorded commit can stop resolving. Say that, rather than dying
# with git's own 128 before this check runs at all: the answer is the same (the model has to be re-synced), but the reason
# has to be readable.
if ! git rev-parse --verify --quiet "$SYNC^{commit}" >/dev/null; then
  echo "  UNRESOLVED  $SYNC is not a commit in this checkout: a rebase merge rewrote it."
  echo "              Set the Sync commit line to the commit that carries this change on the base branch."
  exit 1
fi
CHANGED="$(git diff --name-only "$SYNC" -- $COVERED)"
if [ -z "$CHANGED" ]; then echo "  none"; else echo "$CHANGED" | sed 's/^/  CHANGED  /'; STATUS=1; fi
exit "$STATUS"
