#!/usr/bin/env bash
# Runs the DshRouting model checks and compares each result with what it must be.
#   ./run.sh              every check (about 1 minute)
#   FULL=1 ./run.sh       also the 3-message safety check (about 4 minutes, 43M states)
#   ./run.sh trace NAME   print the full TLC output of one check, e.g. `./run.sh trace no-guard-owned`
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

SAFE_INV="TypeOK CustodyKept NoDoubleRouting StoppedGetsNothing QueueOnlyUndecided EndedHoldsNoDelivered RunningOnlyWhenLive"

# cfg NAME SCEN "Const=VALUE ..." SPEC "Invariants" "Properties"
cfg() {
  local name="$1" scen="$2" overrides="$3" spec="$4" inv="$5" prop="$6" out="$WORK/$1.cfg" o msgs
  case "$scen" in A) msgs="{1, 2}";; B) msgs="{1, 2}";; C) msgs="{1, 2, 3}";; esac
  { echo "SPECIFICATION $spec"; cat base.cfg; } > "$out"
  awk -v m="$msgs" -v t="Typ$scen" '$1=="Msg"{print "    Msg = " m; next} $1=="MsgTyp"{print "    MsgTyp <- " t; next} {print}' "$out" > "$out.t"; mv "$out.t" "$out"
  for o in $overrides; do
    awk -v k="${o%%=*}" -v v="${o#*=}" '$1 == k { print "    " k " = " v; next } { print }' "$out" > "$out.t"; mv "$out.t" "$out"
  done
  if [ "$spec" = SafeSpec ]; then printf 'SYMMETRY Perm\n' >> "$out"; fi
  [ -n "$inv" ]  && printf 'INVARIANTS\n    %s\n' "$inv" >> "$out"
  [ -n "$prop" ] && printf 'PROPERTIES\n    %s\n' "$prop" >> "$out"
  return 0
}
MODULE=DshRoutingMC
tlc() { "$JAVA_BIN" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -deadlock -workers auto -metadir "$WORK/meta-$1" -config "$WORK/$1.cfg" "$MODULE.tla" 2>&1 || true; }

# ocheck NAME EXPECT "Const=VALUE ..." SPEC "Invariants" "Properties"   (outbox module)
ocheck() {
  local name="$1" expect="$2" o
  { echo "SPECIFICATION $4"; cat outbox-base.cfg; } > "$WORK/$name.cfg"
  for o in $3; do awk -v k="${o%%=*}" -v v="${o#*=}" '$1 == k { print "    " k " = " v; next } { print }' "$WORK/$name.cfg" > "$WORK/$name.t"; mv "$WORK/$name.t" "$WORK/$name.cfg"; done
  [ -n "$5" ] && printf 'INVARIANTS\n    %s\n' "$5" >> "$WORK/$name.cfg"
  [ -n "$6" ] && printf 'PROPERTIES\n    %s\n' "$6" >> "$WORK/$name.cfg"
  MODULE=DshOutboxMC; check_run "$name" "$expect"; MODULE=DshRoutingMC
}

FAILED=0
# check NAME EXPECT SCEN "overrides" SPEC "invariants" "properties"      EXPECT = pass | fail:<Name> | fail:temporal
check() { cfg "$1" "$3" "$4" "$5" "$6" "$7"; check_run "$1" "$2"; }
check_run() {
  local name="$1" expect="$2" out got
  out="$(tlc "$name")"
  if [ "${TRACE:-}" = "$name" ]; then echo "$out"; exit 0; fi
  if echo "$out" | grep -q "Model checking completed. No error has been found"; then got=pass
  elif echo "$out" | grep -q "Temporal properties were violated"; then got=fail:temporal
  else got="$(echo "$out" | sed -n -E 's/^Error: (Invariant|Action property) (.*) is violated.*/fail:\2/p' | head -1)"; [ -n "$got" ] || got=error; fi
  if [ "$got" = "$expect" ]; then printf '  ok    %-30s %s\n' "$name" "$got"
  else printf '  FAIL  %-30s got %s, expected %s\n' "$name" "$got" "$expect"; FAILED=1; fi
}
[ "${1:-}" = trace ] && TRACE="${2:?name}"

echo "safety on the code as read (every guard present)"
check safety-A            pass A ""                                    SafeSpec "$SAFE_INV" "StoppedStaysStopped"
check safety-B            pass B ""                                    SafeSpec "$SAFE_INV" "StoppedStaysStopped"
[ -n "${FULL:-}" ] && check safety-C pass C "" SafeSpec "$SAFE_INV" "StoppedStaysStopped"

echo "mutations: remove one guard of the code; the promise it protects must fail"
check no-guard-owned      fail:NoDoubleRouting     A "GuardOwned=FALSE"        SafeSpec "NoDoubleRouting" ""
check no-release-on-end   fail:StoppedGetsNothing  B "ReleaseOnEnd=FALSE"      SafeSpec "StoppedGetsNothing" ""
check no-release-on-refuse fail:CustodyKept        A "ReleaseOnRefuse=FALSE"   SafeSpec "CustodyKept" ""
check stop-allows-attach  fail:StoppedGetsNothing  C "MaxCrash=0 CanPolicyChange=FALSE StopBlocksAttach=FALSE" SafeSpec "StoppedGetsNothing" ""

echo "liveness (fair system steps; the LLM, crashes and hangs are not fair)"
check live-accounted-A    pass           A ""                                  Spec "" "AllAccounted"
check live-accounted-B    pass           B ""                                  Spec "" "AllAccounted"
check live-inbox-stranded fail:temporal A "InboxWakes=FALSE"               Spec "" "AllAccounted"
check no-attach-mandate-check fail:temporal A "AttachChecksMandate=FALSE" Spec "" "AllAccounted"
check no-deadline         fail:temporal  A "Deadline=FALSE"                    Spec "" "AllAccounted"
check hang-stall          fail:temporal  A "CanHang=TRUE"                      Spec "" "NoSilentStall"
check hang-accounted      fail:temporal  A "CanHang=TRUE"                      Spec "" "AllAccounted"
check hang-watchdog-stall pass           A "CanHang=TRUE Watchdog=TRUE"        Spec "" "NoSilentStall"
check hang-watchdog-acct  pass           A "CanHang=TRUE Watchdog=TRUE"        Spec "" "AllAccounted"

echo "probes: each situation must be reachable, or the passes above say nothing about it"
check reach-Resume           fail:NotReach_Resume           A "" SafeSpec "NotReach_Resume" ""
check reach-Unavailable      fail:NotReach_Unavailable      A "" SafeSpec "NotReach_Unavailable" ""
check reach-HandbackAccepted fail:NotReach_HandbackAccepted A "" SafeSpec "NotReach_HandbackAccepted" ""
check reach-Attached         fail:NotReach_Attached         A "" SafeSpec "NotReach_Attached" ""
check reach-Refused          fail:NotReach_Refused          A "" SafeSpec "NotReach_Refused" ""
check reach-ReleasedToEval   fail:NotReach_ReleasedToEval   A "" SafeSpec "NotReach_ReleasedToEval" ""
check reach-CrashDelivered   fail:NotReach_CrashDelivered   A "" SafeSpec "NotReach_CrashDelivered" ""
check reach-Stopped          fail:NotReach_Stopped          B "" SafeSpec "NotReach_Stopped" ""
check reach-StopMsgOnEnded   fail:NotReach_StopMsgOnEnded   B "" SafeSpec "NotReach_StopMsgOnEnded" ""
check reach-WakeByStopOnly   fail:NotReach_WakeByStopOnly B "" SafeSpec "" "NotReach_WakeByStopOnly"
check reach-TwoOwnersAck     fail:NotReach_TwoOwnersAck     C "MaxCrash=0 CanPolicyChange=FALSE" SafeSpec "NotReach_TwoOwnersAck" ""
check reach-ResumeTwice      fail:NotReach_ResumeTwice      C "MaxCrash=0 CanPolicyChange=FALSE" SafeSpec "NotReach_ResumeTwice" ""

echo "outbox / reply path (DshOutbox.tla)"
ocheck outbox-safety     pass           "" SafeSpec "TypeOK AtMostOnceVisible OrderKept DroppedInvisible" ""
ocheck outbox-no-chan-idem fail:AtMostOnceVisible "ChanIdem=FALSE" SafeSpec "AtMostOnceVisible" ""
ocheck outbox-no-order   fail:OrderKept "OrderGuard=FALSE" SafeSpec "OrderKept" ""
ocheck outbox-live       pass           "" Spec "" "EventuallyDone"
ocheck outbox-reach-resent  fail:NotReach_Resent "" SafeSpec "NotReach_Resent" ""
ocheck outbox-reach-second-after-failures fail:NotReach_SecondAfterFailures "" SafeSpec "NotReach_SecondAfterFailures" ""
ocheck outbox-reach-dropped fail:NotReach_Dropped "" SafeSpec "NotReach_Dropped" ""

if [ "$FAILED" = 0 ]; then echo "all checks as expected"; else echo "SOME CHECKS DID NOT GIVE THEIR EXPECTED RESULT"; exit 1; fi
