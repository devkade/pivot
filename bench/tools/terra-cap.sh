#!/bin/bash
# Spending cap for the R-terra arm: every $4 seconds (default 300) reads the proxy's
# gpt-6.1-terra token total since $2. At >= 70M it keeps <batch dir>/HOLD in place (no new trial starts); at >= 80M, or
# on a billing/quota-like error, it also stops every running trial's pivot-run and the batch runner, then exits. Each
# check is one line in $3.
# Usage: terra-cap.sh <batch dir> <since ISO> <log> [every]; BENCH_PROXY_USAGE overrides the usage log.
batch=$1; since=$2; log=$3; every=${4:-300}
tools=$(dirname -- "${BASH_SOURCE[0]}")
while :; do
  j=$(python3 "$tools/terra-usage.py" --since "$since" --json)
  total=$(echo "$j" | python3 -c 'import json,sys; print(json.load(sys.stdin)["total"])')
  billing=$(echo "$j" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["billing_like_errors"]))')
  echo "$(date +%FT%T%z) terra total $total tokens, billing-like errors $billing" >> "$log"
  stop=""
  [ "$total" -ge 80000000 ] && stop="terra total $total >= 80M"
  [ "$billing" -gt 0 ] && stop="billing/quota-like error on terra"
  if [ -n "$stop" ] || [ "$total" -ge 70000000 ]; then
    echo "terra cap: total $total" > "$batch/HOLD"
  fi
  if [ -n "$stop" ]; then
    echo "$(date +%FT%T%z) STOP: $stop" >> "$log"
    pkill -f "run_batch.py.*--name $(basename "$batch")( |$)"
    for c in $(docker ps --format '{{.Names}}' | grep -- '--rterra__.*__env-main-1'); do
      docker exec "$c" sh -c 'for p in /proc/[0-9]*; do n=${p#/proc/}; [ "$n" = "$$" ] && continue; case "$(tr "\0" " " < $p/cmdline 2>/dev/null)" in node*pivot-run*) kill -TERM "$n";; esac; done'
    done
    echo "STOP $stop"
    exit 0
  fi
  [ -f "$B/fixenv-terra-cap.done" ] && exit 0
  sleep "$every"
done
