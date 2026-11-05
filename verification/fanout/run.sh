#!/usr/bin/env bash
# Runs the fan-out model checks and compares each result with what it must be.
#   ./run.sh              every check (about a minute)
#   ./run.sh trace NAME   print the TLC output of one check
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

cfg() { # NAME SCEN "overrides" SPEC "invariants" "properties"
  local name="$1" scen="$2" overrides="$3" spec="$4" inv="$5" prop="$6" out="$WORK/$1.cfg"
  { echo "SPECIFICATION $spec"; cat base.cfg; } > "$out"
  awk -v t="Typ$scen" '$1=="MsgTyp"{print "    MsgTyp <- " t; next}{print}' "$out" > "$out.t"; mv "$out.t" "$out"
  for o in $overrides; do
    awk -v k="${o%%=*}" -v v="${o#*=}" '$1 == k { print "    " k " = " v; next } { print }' "$out" > "$out.t"; mv "$out.t" "$out"
  done
  [ -n "$inv" ] && printf 'INVARIANTS\n    %s\n' "$inv" >> "$out"
  [ -n "$prop" ] && printf 'PROPERTIES\n    %s\n' "$prop" >> "$out"
  return 0
}
tlc() { "$JAVA_BIN" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -deadlock -workers auto -metadir "$WORK/meta-$1" -config "$WORK/$1.cfg" FanOutMC.tla 2>&1 || true; }

FAILED=0
check() { # NAME EXPECT SCEN "overrides" SPEC "invariants" "properties"
  local name="$1" expect="$2" out got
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

if [ "$FAILED" = 0 ]; then echo "all checks as expected"; else echo "SOME CHECKS DID NOT GIVE THEIR EXPECTED RESULT"; exit 1; fi
