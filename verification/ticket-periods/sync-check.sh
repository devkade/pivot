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
# Three: the pre-check, the one after the overflowing retry's compaction gate (#341, retry-only), and the call's own
# re-check (F2). The last is the read the property rests on, because nothing awaits between it and executor.start.
anchor StartAssignChecksStop          packages/core/src/assignment.ts  3 'if (await startBlocked(runtime, input.ticketId))'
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

# A rebase merge rewrites every SHA on the branch, so a recorded commit can stop resolving even though its change is on
# the branch. Find the commit that carries the same patch instead of asking for a follow-up change on every merge:
# `git patch-id` hashes the diff's text and not its parents, so a rewritten commit keeps its id. Same subject first (one
# commit to try), then the whole first-parent history.
# The commit a rebase merge left behind. It is gone from a fresh clone, so this finds it by the patch it carries: a
# rewritten commit has the same patch text under a different parent, and `git patch-id` hashes the text, not the parents.
# That needs the old object, which a rebase leaves reachable through its reflog; when the clone never had it, there is
# nothing to match and the check says so instead of guessing.
#
# A patch is only one commit's change, so an equal patch does not make the candidate a safe stand-in for the record: a
# rebase can land that patch on a base whose covered files differ, and then the drift this check reports is measured from
# a state the model was never synced to. The candidate is accepted only when every covered file has the same blob at both
# commits, which is what makes the baseline the same one the record names.
same_covered() {
  local a="$1" b="$2" file left right
  for file in $COVERED; do
    left="$(git rev-parse --verify --quiet "$a:$file" 2>/dev/null || true)"
    right="$(git rev-parse --verify --quiet "$b:$file" 2>/dev/null || true)"
    [ "$left" = "$right" ] || return 1
  done
  return 0
}

resolve_sync() {
  local sha="$1" wanted candidate
  # On the history, not merely in the object store: a rebase leaves the old commit dangling, which `rev-parse --verify`
  # still answers for, but nothing on the branch is that commit any more.
  if git merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then printf '%s' "$sha"; return 0; fi
  git cat-file commit "$sha" >/dev/null 2>&1 || return 1
  wanted="$(git diff "$sha^" "$sha" 2>/dev/null | git patch-id --stable | cut -d' ' -f1)"
  [ -n "$wanted" ] || return 1
  while read -r candidate; do
    [ -n "$candidate" ] || continue
    [ "$(git diff "$candidate^" "$candidate" 2>/dev/null | git patch-id --stable | cut -d' ' -f1)" = "$wanted" ] || continue
    same_covered "$sha" "$candidate" || continue
    printf '%s' "$candidate"; return 0
  done <<EOF
$(git rev-list HEAD)
EOF
  return 1
}

target="$(resolve_sync "$SYNC" || true)"
if [ -z "$target" ]; then
  echo "  UNRESOLVED  $SYNC is not a commit in this checkout, and no commit here carries its patch."
  echo "              Set the Sync commit line to the commit that carries this change on the base branch."
  exit 1
fi
if [ "$target" != "$SYNC" ]; then
  echo "  REWRITTEN   $SYNC was rewritten; using $target, which carries the same patch."
fi
CHANGED="$(git diff --name-only "$target" -- $COVERED)"
if [ -z "$CHANGED" ]; then echo "  none"; else echo "$CHANGED" | sed 's/^/  CHANGED  /'; STATUS=1; fi
exit "$STATUS"
