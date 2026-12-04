#!/usr/bin/env bash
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

FAILED=0
START=$SECONDS
# Temporal counterexamples use configs with a single PROPERTY. TLC reports no name.
check() {
  local name="$1" expect="$2" spec=PivotTickets cfg="cfg/$1.cfg" log="$WORK/$1.log"
  local status=0 got=error start=$SECONDS
  [[ "$name" != router-* ]] || spec=RouterOutbox
  "$JAVA_BIN" -XX:+UseParallelGC -Xmx8g -cp "$JAR" tlc2.TLC -deadlock -workers auto \
    -metadir "$WORK/$name" -config "$cfg" "$spec.tla" > "$log" 2>&1 || status=$?
  case "$status" in
    0) if grep -Fxq 'Model checking completed. No error has been found.' "$log"; then got=PASS; fi ;;
    12) got="$(sed -n 's/^Error: Invariant \([[:alnum:]_]*\) is violated\.$/VIOLATE \1/p' "$log")"
        got="${got:-error}" ;;
    13) if grep -Fxq 'Error: Temporal properties were violated.' "$log"; then
          got="$(awk '$1 == "PROPERTY" && NF == 2 { print "VIOLATE " $2 }' "$cfg")"
          got="${got:-error}"
        fi ;;
  esac
  printf '%-33s expected %-31s actual %s (%ss)\n' "$name" "$expect" "$got" "$((SECONDS - start))"
  if [[ "$got" != "$expect" ]]; then
    printf 'WRONG: %s (TLC exit %s)\n' "$name" "$status" >&2
    cat "$log" >&2
    FAILED=1
  fi
}

check A-safe PASS
check B-safe PASS
check router-NoDuplicatePost PASS
check router-SentIsPosted PASS
for bound in LB LA0; do
  for property in StopConverges DecidedEnds OpenGetsStart LockFreed StoppedGoesQuiet; do
    check "$bound-$property" PASS
  done
done
check router-ReceiptsEnd PASS

# V1–V7 of the lifecycle report, each against the code that fixed it (integration/all 9815d6d0). A-safe and B-safe
# also check the V1, V3 and V4 invariants (SafeSet).
check ResultRelayedOnce PASS                 # V1 report.ts keeps the first ending
check SessionLimitHanded-c0 PASS             # V2 driveDeliveries skips holdsSession false
check SessionLimitUndecided PASS             # V3 a leftover "reserved" keeps its slot
check NoStartAfterEnd PASS                   # V4 startBlocked re-checks ended
check NoStartAfterDecided PASS               # V4 startBlocked re-checks a recorded result
check router-NoOpeningAfterReadableReply PASS  # V5 a history match returns the post's order; L3 (c54f91ee) below
check router-HandoverDelivered PASS          # V6 the console retries with the same id
# V7: the start phase no longer joins its drive. LB-DecidedEnds and LA0-DecidedEnds above pass with no fairness for
# either 30 s timer (FairSpec gives them none).

check SessionLimitHanded PASS                # L2 Recovery acts only on periods in settle before resume (d88e5c00)
check SessionLimitHanded-c1 PASS             # L2 with a Resume and a crash
# L3: endFailedReceipt confirms the last attempt from the history (c54f91ee); R2' above and ProbeFinalConfirm below.

# Open findings at ff413a48. Flip to PASS when the code closes them.
check SessionLimit-c0 'VIOLATE SessionLimit'                     # L1 an Executor left running across Resume
check router-NoOpeningAfterReply 'VIOLATE NoOpeningAfterReply'   # L3b the final history read throws
check router-HandoverDelivered-no-retry 'VIOLATE HandoverDelivered'  # V6 needs the person to resend

for probe in ProbeResume ProbeRefused ProbeRecoveredStop ProbeTwoRunning ProbeCrashThenStart \
  ProbeDeliverDriven ProbeStopped ProbeStopTimeout ProbeDeliverWait ProbeSettleAfterCrash \
  ProbeIgnoredEnding ProbeRefusedLedger ProbeReservedReplay ProbeDecidedAtCall ProbeQueuedBehindWait \
  ProbeResumedStartAfterCrash; do
  check "A2-$probe" "VIOLATE $probe"
done
for probe in ProbeDedupedThenDropped ProbeRetryDelivers ProbeFinalConfirm; do
  check "router-$probe" "VIOLATE $probe"
done

if [[ "$FAILED" != 0 ]]; then
  echo "RESULT: unexpected model check results ($((SECONDS - START))s)" >&2
  exit 1
fi
echo "RESULT: all checks matched ($((SECONDS - START))s)"
