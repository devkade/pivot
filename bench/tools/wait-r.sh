#!/bin/bash
# exits 0 when R's batches are done and the VM is idle; prints status every 15 min
# Usage: wait-r.sh [poll count]; BENCH_HOME locates jobs, BENCH_IDLE_IGNORE optionally excludes matching container names (ERE).
quiet=0
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
for i in $(seq 1 ${1:-7}); do
  busy=$(pgrep -f run_batch.py | wc -l | tr -d ' ')
  ctr=$(docker ps --format '{{.Names}}' | awk -v skip="${BENCH_IDLE_IGNORE:-}" 'skip == "" || $0 !~ skip {n++} END {print n+0}')
  b0s=$(ls -d "$B"/jobs/*__dev-v1-b0s 2>/dev/null | head -1)
  r=$(ls -d "$B"/jobs/*__dev-v1-r 2>/dev/null | head -1)
  echo "$(date +%H:%M) run_batch=$busy containers=$ctr b0s=${b0s:+$(ls "$b0s" | grep -c __)} r=${r:+$(ls "$r" | grep -c __)}"
  if [ "$busy" = 0 ] && [ "$ctr" = 0 ]; then
    quiet=$((quiet+1))
    if [ -n "$b0s" ] && [ -n "$r" ]; then echo DONE; exit 0; fi
    [ $quiet -ge 2 ] && { echo QUIET; exit 0; }
  else quiet=0; fi
  sleep 900
done
exit 1
