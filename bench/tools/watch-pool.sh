#!/bin/bash
# Usage: watch-pool.sh <job dir> <stats.tsv> [every seconds] [available RAM threshold MB]
# Prints a STATUS line every $3 seconds (default 1200) for job dir $1 with sampler file $2: trials done/running, the
# running trials' ages (from their main container's start), VM memory/swap; an OVER2H line once per trial running past
# 2 hours, a LOWRAM line when the VM's available RAM drops below $4 MB (default 500), an OOM line when the VM's kernel
# log shows one.
job=$1; stats=$2; every=${3:-1200}; min_avail_mb=${4:-500}
warned=$(mktemp)
while :; do
  now=$(date +%s)
  done_n=$(ls "$job"/*/result.json 2>/dev/null | wc -l | tr -d ' ')
  running=""
  for name in $(docker ps --format '{{.Names}}' | grep -- '__env-main-1'); do
    trial=${name%__env-main-1}
    started=$(TZ=UTC date -j -f '%Y-%m-%dT%H:%M:%S' "$(docker inspect -f '{{.State.StartedAt}}' "$name" | cut -c1-19)" +%s)
    age_min=$(( (now - started) / 60 ))
    running+=" $trial:${age_min}m"
    if [ "$age_min" -ge 120 ] && ! grep -qx "$trial" "$warned"; then
      echo "$trial" >> "$warned"
      echo "OVER2H $trial ${age_min}m"
    fi
  done
  vm=$(awk -F'\t' '$2=="vm"' "$stats" | tail -1 | cut -f3)
  avail=$(echo "$vm" | awk '{print $8}')
  oom=$(echo "$vm" | awk '{print $7}')
  [ -n "$avail" ] && [ "$avail" -lt "$min_avail_mb" ] && echo "LOWRAM vm available ${avail} MB"
  [ -n "$oom" ] && [ "$oom" -gt 0 ] && echo "OOM vm kernel log shows ${oom} out-of-memory lines"
  echo "STATUS $(date +%H:%M) done=$done_n running:$running | vm: $vm"
  sleep "$every"
done
