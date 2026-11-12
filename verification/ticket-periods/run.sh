#!/usr/bin/env bash
# Runs the TicketPeriods model checks and compares each result with what it must be.
#   ./run.sh              every check (about a minute)
#   ./run.sh trace NAME   print the full TLC output of one check, e.g. `./run.sh trace f1-current-code`
# Exit 0 only when every check gives its expected result.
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
  echo "no working Java found: install a JRE (e.g. brew install openjdk@21) or set JAVA=/path/to/java" >&2
  exit 2
}
JAVA_BIN="$(find_java)"

if [ ! -f "$JAR" ]; then
  mkdir -p "$CACHE"
  curl -fsSL -o "$JAR.part" "https://github.com/tlaplus/tlaplus/releases/download/v$TLA_VERSION/tla2tools.jar"
  mv "$JAR.part" "$JAR"
fi
echo "$TLA_SHA256  $JAR" | shasum -a 256 -c - >/dev/null || { echo "tla2tools.jar checksum mismatch: delete $JAR" >&2; exit 2; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

ALL_INVARIANTS="TypeOK StoppedNeverResumes NoExecutorCallAfterStopIntent NoRelayAfterStop StopLeavesQuiet StopSealsLane ResultRelayedOnce OnePeriodOpen EndedLaneSealed DecidedPeriodCanEnd"
PROBES="ProbeStoppedResumedPeriod ProbeCrashAfterStopIntent ProbeRecoveryFinishedStop ProbeLiveDeliveryDriven ProbeResumedPeriodCompleted ProbeRecoveryAbortsLatch ProbeStopWhileStartPending ProbeDeliverLockedOutByStop ProbeStopTimedOutThenDelivered ProbeStopBetweenStartCheckAndCall"

# cfg NAME "Const=VALUE ..." "Inv1 Inv2"   writes $WORK/NAME.cfg
cfg() {
  local name="$1" overrides="$2" invariants="$3" out="$WORK/$1.cfg" o
  cp base.cfg "$out"
  for o in $overrides; do
    awk -v k="${o%%=*}" -v v="${o#*=}" '$1 == k { print "    " k " = " v; next } { print }' "$out" > "$out.tmp"
    mv "$out.tmp" "$out"
  done
  printf 'INVARIANTS\n    %s\n' "$invariants" >> "$out"
}

tlc() { # NAME -> output on stdout
  "$JAVA_BIN" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -deadlock -workers auto -metadir "$WORK/meta-$1" -config "$WORK/$1.cfg" TicketPeriods.tla 2>&1 || true
}

FAILED=0
# check NAME EXPECT "Const=VALUE ..." "Invariants"     EXPECT = pass | fail:<Invariant>
check() {
  local name="$1" expect="$2" overrides="$3" invariants="$4" out got
  cfg "$name" "$overrides" "$invariants"
  out="$(tlc "$name")"
  if echo "$out" | grep -q "Model checking completed. No error has been found"; then got=pass
  else got="$(echo "$out" | sed -n 's/^Error: Invariant \(.*\) is violated.*/fail:\1/p' | head -1)"; [ -n "$got" ] || got="error"; fi
  if [ "$got" = "$expect" ]; then printf '  ok    %-34s %s\n' "$name" "$got"
  else printf '  WRONG %-34s expected %s, got %s\n' "$name" "$expect" "$got"; FAILED=1; fi
  echo "$out" > "$WORK/$name.out"
}

run_all() {
  echo "Properties (fixed bounds: MaxP=3 MaxCrashes=2 MaxStops=2)"
  echo "-- finding F2 (open, 314afe4): refuseOverLimit awaits between isStopping and executor.start, so a stop intent lands between them"
  check safety-current-code fail:NoExecutorCallAfterStopIntent "" "$ALL_INVARIANTS"
  check f2-stop-returns-while-running fail:StopLeavesQuiet "" "StopLeavesQuiet"
  echo "-- the start check and call as one step again (the shape before 314afe4, or a fix): every property holds"
  check safety-one-step-start pass "StartCheckAndCallOneStep=TRUE" "$ALL_INVARIANTS"
  echo "-- finding F1 (fixed): without the start-commit guard in report.ts, a late Report leaves a period that can never end"
  check f1-guard-removed fail:DecidedPeriodCanEnd "ReportNeedsStartCommit=FALSE" "DecidedPeriodCanEnd"
  check f1-needs-late-reports pass "StartCheckAndCallOneStep=TRUE ReportNeedsStartCommit=FALSE LateReports=FALSE" "$ALL_INVARIANTS"
  echo "-- each guard of the code removed in turn, on the one-step start so F2 does not hide it: the property it protects must fail"
  check no-start-commit-check fail:StopSealsLane "StartCheckAndCallOneStep=TRUE StartCommitChecksStop=FALSE StopConverges=FALSE" "$ALL_INVARIANTS"
  check no-start-assign-check fail:NoExecutorCallAfterStopIntent "StartCheckAndCallOneStep=TRUE StartAssignChecksStop=FALSE" "$ALL_INVARIANTS"
  check no-report-stopping-check fail:NoRelayAfterStop "StartCheckAndCallOneStep=TRUE ReportChecksStopping=FALSE" "$ALL_INVARIANTS"
  check no-deliver-and-drive-stop-checks fail:NoExecutorCallAfterStopIntent "StartCheckAndCallOneStep=TRUE DriveChecksStop=FALSE DeliverChecksStopping=FALSE" "$ALL_INVARIANTS"
  check no-drive-stop-check-alone fail:NoExecutorCallAfterStopIntent "StartCheckAndCallOneStep=TRUE DriveChecksStop=FALSE" "$ALL_INVARIANTS"
  echo "-- a redundant guard: deliver's own stopping check is covered by the drive check (removing it alone changes nothing)"
  check no-deliver-stopping-check-alone pass "StartCheckAndCallOneStep=TRUE DeliverChecksStopping=FALSE" "$ALL_INVARIANTS"
  check no-rt-lock fail:NoExecutorCallAfterStopIntent "StartCheckAndCallOneStep=TRUE UseLock=FALSE" "$ALL_INVARIANTS"
  check no-seal-at-intent fail:StopSealsLane "StartCheckAndCallOneStep=TRUE StopSealsLaneAtIntent=FALSE" "$ALL_INVARIANTS"
  check no-recovery-abort-latch fail:DecidedPeriodCanEnd "StartCheckAndCallOneStep=TRUE RecoveryAbortsLatch=FALSE ReportNeedsStartCommit=FALSE" "DecidedPeriodCanEnd"
  echo "-- reachability: every probe must be violated (the situation is reachable)"
  local p
  for p in $PROBES; do check "reach-$p" "fail:$p" "" "$p"; done
}

if [ "${1:-}" = "trace" ]; then
  TRACE="${2:?name of a check}"
  run_all >/dev/null 2>&1 || true
  [ -f "$WORK/$TRACE.out" ] || { echo "no check named $TRACE" >&2; exit 2; }
  cat "$WORK/$TRACE.out"
  exit 0
fi
run_all
if [ "$FAILED" -ne 0 ]; then echo "RESULT: the model checks do not match their expected results"; exit 1; fi
echo "RESULT: all checks match their expected results"
