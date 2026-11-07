#!/usr/bin/env bash
# Runs the fan-out model checks and compares each result with what it must be.
#   ./run.sh              every check of both models (about 6 minutes)
#   ./run.sh trace NAME   print the TLC output of one check, and run no other
# Exit 0 only when every check gives the result it declares.
set -euo pipefail
cd "$(dirname "$0")"

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
CACHE="${PIVOT_VERIFY_CACHE:-$HOME/.cache/pivot-verification}"
JAR="$CACHE/tla2tools-$TLA_VERSION.jar"
find_java() {
  local c
  for c in "${JAVA:-}" "$(command -v java || true)" /opt/homebrew/opt/openjdk*/bin/java /usr/local/opt/openjdk*/bin/java; do
    [ -n "$c" ] && [ -x "$c" ] && "$c" -version >/dev/null 2>&1 && { echo "$c"; return; }
  done
  echo "no working Java found: brew install openjdk@21 or set JAVA=/path/to/java" >&2; exit 2
}
JAVA_BIN="$(find_java)"
if [ ! -f "$JAR" ]; then
  mkdir -p "$CACHE"
  curl -fsSL -o "$JAR.part" "https://github.com/tlaplus/tlaplus/releases/download/v$TLA_VERSION/tla2tools.jar"; mv "$JAR.part" "$JAR"
fi
echo "$TLA_SHA256  $JAR" | shasum -a 256 -c - >/dev/null || { echo "tla2tools.jar checksum mismatch" >&2; exit 2; }
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

SAFE="TypeOK CustodyKept NoDoubleRouting StoppedHoldsNothing HandedBackNotTaken"

# Which model the checks below run against. The release model has no message-type scenario, so SCEN is empty for it.
BASE=base.cfg
MODULE=FanOutMC.tla

cfg() { # NAME SCEN "overrides" SPEC "invariants" "properties"
  local name="$1" scen="$2" overrides="$3" spec="$4" inv="$5" prop="$6" out="$WORK/$1.cfg"
  { echo "SPECIFICATION $spec"; cat "$BASE"; } > "$out"
  if [ -n "$scen" ]; then
    awk -v t="Typ$scen" '$1=="MsgTyp"{print "    MsgTyp <- " t; next}{print}' "$out" > "$out.t"; mv "$out.t" "$out"
  fi
  for o in $overrides; do
    awk -v k="${o%%=*}" -v v="${o#*=}" '$1 == k { print "    " k " = " v; next } { print }' "$out" > "$out.t"; mv "$out.t" "$out"
  done
  [ -n "$inv" ] && printf 'INVARIANTS\n    %s\n' "$inv" >> "$out"
  [ -n "$prop" ] && printf 'PROPERTIES\n    %s\n' "$prop" >> "$out"
  return 0
}
tlc() { "$JAVA_BIN" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -deadlock -workers auto -metadir "$WORK/meta-$1" -config "$WORK/$1.cfg" "$MODULE" 2>&1 || true; }

FAILED=0
check() { # NAME EXPECT SCEN "overrides" SPEC "invariants" "properties"
  local name="$1" expect="$2" out got
  # `trace` asks for one check, so run that one and nothing else.
  if [ -n "${TRACE:-}" ] && [ "$TRACE" != "$1" ]; then return 0; fi
  cfg "$1" "$3" "$4" "$5" "$6" "$7"
  out="$(tlc "$1")"
  if [ "${TRACE:-}" = "$1" ]; then echo "$out"; exit 0; fi
  if echo "$out" | grep -q "Model checking completed. No error has been found"; then got=pass
  elif echo "$out" | grep -q "Temporal properties were violated"; then got=fail:temporal
  else got="$(echo "$out" | sed -n -E 's/^Error: (Invariant|Action property) (.*) is violated.*/fail:\2/p' | head -1)"; [ -n "$got" ] || got=error; fi
  if [ "$got" = "$expect" ]; then printf '  ok    %-32s %s\n' "$1" "$got"
  else printf '  FAIL  %-32s got %s, expected %s\n' "$1" "$got" "$expect"; FAILED=1; fi
}
[ "${1:-}" = trace ] && TRACE="${2:?name}"

echo "safety, both settings of the switch"
check safety-off-A   pass A "FanOut=FALSE" SafeSpec "$SAFE" ""
check safety-off-B   pass B "FanOut=FALSE" SafeSpec "$SAFE" ""
check safety-on-A    pass A "FanOut=TRUE"  SafeSpec "$SAFE" ""
check safety-on-B    pass B "FanOut=TRUE"  SafeSpec "$SAFE" ""

echo "mutations: remove one guard; the promise it protects must fail"
check no-owner-blocks fail:NoDoubleRouting    A "FanOut=TRUE OwnerBlocksMain=FALSE"  SafeSpec "NoDoubleRouting" ""
# deliver is once per Trigger and Ticket (its `gave` record), so a handed-back Trigger
# cannot come back to the same Ticket even without the guard: HandbackOnce is redundant
# in Pivot, where superagent needs it because its own Workers hold the Trigger.
check handback-once-redundant pass A "FanOut=TRUE HandbackOnce=FALSE"     SafeSpec "HandedBackNotTaken" ""
check no-release-stop fail:StoppedHoldsNothing B "FanOut=TRUE ReleaseOnStop=FALSE"    SafeSpec "StoppedHoldsNothing" ""
check no-release-end  fail:temporal            A "FanOut=TRUE ReleaseOnEnd=FALSE"     Spec "" "AllSettled"
check no-deadline     fail:temporal            A "FanOut=FALSE Deadline=FALSE"        Spec "" "AllSettled"

echo "liveness: the system's own steps are fair; Main, crashes and stalls are not"
check live-off        pass           A "FanOut=FALSE" Spec "" "AllSettled"
check live-on         pass           A "FanOut=TRUE"  Spec "" "AllSettled"
check stall-no-watchdog fail:temporal A "FanOut=TRUE CanStall=TRUE"                   Spec "" "NoSilentStall"
check stall-unsettled   fail:temporal A "FanOut=TRUE CanStall=TRUE"                   Spec "" "AllSettled"
check stall-watchdog    pass          A "FanOut=TRUE CanStall=TRUE Watchdog=TRUE"      Spec "" "NoSilentStall"
# After the report the model lets the Ticket go on, so its held input is taken and
# reported anyway. The release matters when the person does NOT go on, which this
# model does not represent (see README, limitations).
check stall-watchdog-reports pass A "FanOut=TRUE CanStall=TRUE Watchdog=TRUE WatchdogReleases=FALSE" Spec "" "AllSettled"
check stall-watchdog-releases pass        A "FanOut=TRUE CanStall=TRUE Watchdog=TRUE"      Spec "" "AllSettled"

echo "probes: each situation must be reachable, or the passes above say nothing"
check reach-fanout-owned  fail:NotReach_FanOutOwned   A "FanOut=TRUE" SafeSpec "NotReach_FanOutOwned" ""
check reach-two-owners    fail:NotReach_TwoOwners     A "FanOut=TRUE" SafeSpec "NotReach_TwoOwners" ""
check reach-handback      fail:NotReach_Handback      A "FanOut=TRUE" SafeSpec "NotReach_Handback" ""
check reach-handback-twice fail:NotReach_HandbackTwice A "FanOut=TRUE HandbackOnce=FALSE" SafeSpec "NotReach_HandbackTwice" ""
check reach-release       fail:NotReach_Release       A "FanOut=TRUE" SafeSpec "NotReach_Release" ""
check reach-stopped       fail:NotReach_Stopped       B "FanOut=TRUE" SafeSpec "NotReach_Stopped" ""
check reach-unavail       fail:NotReach_Unavail       A "FanOut=FALSE" SafeSpec "NotReach_Unavail" ""
check reach-ignored       fail:NotReach_Ignored       A "FanOut=FALSE" SafeSpec "NotReach_Ignored" ""
check reach-stalled       fail:NotReach_Stalled       A "FanOut=TRUE CanStall=TRUE" SafeSpec "NotReach_Stalled" ""

# ---------------------------------------------------------------------------
# FanOutRelease: where a fan-out Trigger ends up, read off the records themselves (F4e).
# ---------------------------------------------------------------------------
BASE=release-base.cfg
MODULE=FanOutReleaseMC.tla
ONE="ExactlyOnePlace"
# The proposed rule: one write-once `answered` fact on the Trigger, written at the settle that completes a period,
# for its ledger AND its own resume text; every release decided from the Trigger's record; the index only for finding.
PROPOSED="TerminalFact=TRUE MarkResume=TRUE TriggerDecides=TRUE IndexDiscovery=TRUE"
# The live hand-over path alone: no resumed branch, no stop, no handback. Everything F1 to F4d landed lives here.
LIVE="CanResumeHandover=FALSE CanStop=FALSE CanHandback=FALSE"

# The F4f fix: a switch's `dropped` ending is not a Report, so it writes no fact, and it releases what its period held.
FIXED="$PROPOSED FactOnOwnReport=TRUE SwitchReleases=TRUE"
# The F4g fix: the same fact, written by the commit that records the Report instead of by the seal that follows it.
F4G="$FIXED FactAtReport=TRUE"

echo "the rule the code has today: the live path holds, three other sites are one class of defect"
check release-current-live-path   pass            "" "$LIVE"                        SafeSpec "TypeOK $ONE" ""
check release-current-f4e         fail:$ONE       "" "CanStop=FALSE CanHandback=FALSE" SafeSpec "$ONE" ""
check release-current-stop        fail:$ONE       "" "CanHandback=FALSE"             SafeSpec "$ONE" ""
check release-current-handback    fail:$ONE       "" "CanStop=FALSE CanResumeHandover=FALSE" SafeSpec "$ONE" ""

echo "each landed fix is load-bearing on the live path, so the model describes the code"
check release-no-index-at-receive fail:$ONE "" "$LIVE IndexAtReceive=FALSE"  SafeSpec "$ONE" ""
check release-no-landed-check     fail:$ONE "" "$LIVE LandedCheck=FALSE"     SafeSpec "$ONE" ""
check release-no-settle-prune     fail:$ONE "" "$LIVE SettlePrune=FALSE"     SafeSpec "$ONE" ""
check release-no-fault-release    fail:$ONE "" "$LIVE CanFaultRelease=FALSE" SafeSpec "$ONE" ""

echo "the proposed rule: the Trigger's own record decides, at every site"
check release-proposed            pass "" "$PROPOSED"           SafeSpec "TypeOK $ONE" ""
check release-proposed-two        pass "" "$PROPOSED Trg={1,2}" SafeSpec "TypeOK $ONE" ""

echo "mutations of the proposed rule: remove one guard, the promise must fail"
check release-no-terminal-fact    fail:$ONE "" "$PROPOSED TerminalFact=FALSE"   SafeSpec "$ONE" ""
check release-no-mark-resume      fail:$ONE "" "$PROPOSED MarkResume=FALSE CanStop=FALSE CanHandback=FALSE" SafeSpec "$ONE" ""
check release-no-trigger-decides  fail:$ONE "" "$PROPOSED TriggerDecides=FALSE" SafeSpec "$ONE" ""
check release-no-index-discovery  fail:$ONE "" "$PROPOSED IndexDiscovery=FALSE" SafeSpec "$ONE" ""
# The proposed rule does not replace two fixes the code already has: one keeps the index findable across a crash,
# the other keeps a post-commit failure from reading as a refusal. Both still break it on their own.
check release-no-resume-suppress  fail:$ONE "" "$PROPOSED ResumeSuppress=FALSE" SafeSpec "$ONE" ""
check release-prop-no-landed      fail:$ONE "" "$PROPOSED LandedCheck=FALSE"    SafeSpec "$ONE" ""
check release-prop-no-index       fail:$ONE "" "$PROPOSED IndexAtReceive=FALSE" SafeSpec "$ONE" ""
# ... and it makes one of them unnecessary for safety: with the terminal fact in place, a key the settle forgot to
# prune is refused by the rule instead of released. The prune still bounds the index's growth, which this cannot see.
check release-settle-prune-moot   pass      "" "$PROPOSED SettlePrune=FALSE"    SafeSpec "TypeOK $ONE" ""

echo "F4f: a retry that switches Executor ends the period without a Report of its own"
# The rule as it landed in b0501f6: the settle takes the switch's synthetic `dropped` result for a completing Report,
# so the fact is written about a Trigger nobody reported on and no site may ever release it again.
check release-current-f4f      fail:$ONE "" "$PROPOSED CanRetrySwitch=TRUE"                      SafeSpec "$ONE" ""
# The fact change alone does not close it: the settle still prunes the index key its ledger names and the new period is
# handed nothing, so the Trigger ends nowhere. The release alone does close it, which is what makes it the load-bearing
# half. The code takes both, so that what the fact claims about a Trigger stays true at every ending a period has.
check release-f4f-fact-only    fail:$ONE "" "$PROPOSED CanRetrySwitch=TRUE FactOnOwnReport=TRUE"  SafeSpec "$ONE" ""
check release-f4f-release-only pass      "" "$PROPOSED CanRetrySwitch=TRUE SwitchReleases=TRUE"   SafeSpec "TypeOK $ONE" ""
check release-f4f-fixed        pass      "" "$FIXED CanRetrySwitch=TRUE"                          SafeSpec "TypeOK $ONE" ""
check release-f4f-two          pass      "" "$FIXED CanRetrySwitch=TRUE Trg={1,2}"                SafeSpec "TypeOK $ONE" ""

echo "F4g: the seal of a period whose Report is recorded can itself fault"
# The rule as it landed in 88627c1 writes the fact in the seal's own commit, and a fault at the restart limit means
# there is no such commit. The result that says the run reported dies with the task's own documents, so the next
# boot's faulted-period release reads a Trigger that still looks unanswered and sends it to Main a second time.
# Stop and handback are off so the shortest counterexample is the boot's own faulted-period release, the site the
# replayed test drives; with them on the same gap also lets a later period's Executor hand the Trigger back.
check release-current-f4g      fail:$ONE "" "$FIXED CanFaultAfterReport=TRUE CanStop=FALSE CanHandback=FALSE"    SafeSpec "$ONE" ""
# Writing the same fact one commit earlier, in the commit that records the Report, closes it: that commit is the last
# one that can read the period's ledger, and nothing can be handed to a period whose result is recorded, so the set it
# marks is the same one the seal would have marked.
check release-f4g-fixed        pass      "" "$F4G CanRetrySwitch=TRUE CanFaultAfterReport=TRUE"                SafeSpec "TypeOK $ONE" ""
check release-f4g-two          pass      "" "$F4G CanRetrySwitch=TRUE CanFaultAfterReport=TRUE Trg={1,2}"      SafeSpec "TypeOK $ONE" ""
# Every earlier site stays closed with the fact written at the Report, with no other guard changed.
check release-f4g-f4e          pass      "" "$F4G"                                                            SafeSpec "TypeOK $ONE" ""
# And F4f's own half of the fix is subsumed: a switch's result is not a Report, so with the fact written at the Report
# there is nothing left for `FactOnOwnReport` to turn off. The release at the switch is still load-bearing.
check release-f4g-own-report-moot pass   "" "$PROPOSED FactAtReport=TRUE SwitchReleases=TRUE CanRetrySwitch=TRUE CanFaultAfterReport=TRUE" SafeSpec "TypeOK $ONE" ""
check release-f4g-no-switch-release fail:$ONE "" "$PROPOSED FactAtReport=TRUE FactOnOwnReport=TRUE CanRetrySwitch=TRUE CanFaultAfterReport=TRUE" SafeSpec "$ONE" ""
# The boot's faulted-period release keeps its job: a period that faults with no Report of its own writes no fact, so
# what it held is still only findable through the index, and nothing else gives it back.
check release-f4g-fault-release-still fail:$ONE "" "$F4G CanFaultAfterReport=TRUE CanFaultRelease=FALSE" SafeSpec "$ONE" ""

echo "probes: each dangerous state must be reachable, or the passes above say nothing"
check release-reach-switch-holds fail:NotReach_SwitchHolds "" "$FIXED CanRetrySwitch=TRUE" SafeSpec "NotReach_SwitchHolds" ""
check release-reach-reported-fault fail:NotReach_ReportedThenFault "" "$F4G CanFaultAfterReport=TRUE" SafeSpec "NotReach_ReportedThenFault" ""
check release-reach-resume-handover fail:NotReach_ResumeHandover   "" "$PROPOSED" SafeSpec "NotReach_ResumeHandover" ""
check release-reach-fault-answered  fail:NotReach_FaultAfterAnswer "" "$PROPOSED" SafeSpec "NotReach_FaultAfterAnswer" ""
check release-reach-commit-no-handoff fail:NotReach_CommitNoHandoff "" "$PROPOSED" SafeSpec "NotReach_CommitNoHandoff" ""
check release-reach-crashed-handover fail:NotReach_CrashedHandover "" "$PROPOSED" SafeSpec "NotReach_CrashedHandover" ""
check release-reach-answered        fail:NotReach_Answered         "" "$PROPOSED" SafeSpec "NotReach_Answered" ""
check release-reach-released        fail:NotReach_ReleasedToMain   "" "$PROPOSED" SafeSpec "NotReach_ReleasedToMain" ""

if [ "$FAILED" = 0 ]; then echo "all checks as expected"; else echo "SOME CHECKS DID NOT GIVE THEIR EXPECTED RESULT"; exit 1; fi
