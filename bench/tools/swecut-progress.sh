#!/bin/bash
# Usage: swecut-progress.sh <job dir> <trial count>; BENCH_HOME locates the sampler and logs.
# Logs the pool every 15 minutes until its job is written.
B=$(cd -- "${BENCH_HOME:-$HOME/.pivot-dev/bench}" && pwd) || exit
J=${1:?job directory required}; total=${2:?trial count required}
J=$(cd -- "$J" && pwd) || exit
P=$B/dev-v1-swecut.progress.log
S=$B/stats/dev-v1-ultimate.tsv
while :; do
  dn=0; rn=0
  for d in "$J"/*__*/; do [ -d "$d" ] || continue; if [ -f "$d/result.json" ]; then dn=$((dn+1)); else rn=$((rn+1)); fi; done
  others=""
  for j in "$B"/jobs/*/; do
    [ "$j" = "$J/" ] && continue
    for d in "$j"*__*/; do [ -d "$d" ] && [ ! -f "$d/result.json" ] && others="$others$(basename "$j")/$(basename "$d") "; done
  done
  vm=$(awk -F'\t' '$2=="vm"' "$S" | tail -1 | awk '{print "avail", $NF, "swap", $(NF-2)}')
  echo "$(date '+%FT%T%z') swecut done=$dn running=$rn of $total; others: ${others:-none}; vm $vm" >> "$P"
  if grep -q '^job:' "$B/dev-v1-swecut.log"; then
    echo "END $(date '+%Y-%m-%dT%H:%M:%S%z')" >> "$B/dev-v1-swecut.launch.txt"
    echo finished
    exit 0
  fi
  sleep 900
done
