#!/bin/bash
# Memory guard for the dev-v1-swecut pool (lead's rule, 2026-11-25): when the Docker VM's swap passes 4500 MB or its
# available memory is under 700 MB in two consecutive samples, every bundle Harbor has not started yet is moved out of
# the job's task directory and run later in a follow-up job at concurrency 3 or less.
# Known failure (2026-11-25 22:01): Harbor checks each local task's path when it queues it and a missing one ends the
# whole job, cancelling the trials still running. Do not reuse this as is; holding needs Harbor to stop scheduling.
# Usage: swecut-guard.sh <job dir>; BENCH_HOME locates the sampler, bundles and logs.
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
S=$B/stats/dev-v1-ultimate.tsv
G=$B/dev-v1-swecut.guard.log
TASKS=$B/bundles/dev-v1-swecut/tasks
HELD=$B/bundles/dev-v1-swecut/held
J=${1:?job directory required}
echo "$(date '+%FT%T%z') guard armed: swap > 4500 MB or avail < 700 MB in 2 consecutive VM samples" >> "$G"
last=""
while ! grep -q '^job:' "$B/dev-v1-swecut.log"; do
  sample=$(awk -F'\t' '$2=="vm"' "$S" | tail -2)
  if [ "$sample" != "$last" ] && [ "$(echo "$sample" | wc -l)" -eq 2 ]; then
    last=$sample
    verdict=$(echo "$sample" | awk '{n++; avail=$NF; swap=$(NF-2); oom=$(NF-1); if (swap > 4500 || avail < 700) bad++; if (oom > 0) o++} END {if (o) print "oom"; else if (bad == 2) print "hold"}')
    if [ -n "$verdict" ]; then
      echo "$(date '+%FT%T%z') trigger=$verdict samples: $(echo "$sample" | tr '\t\n' ' ;')" >> "$G"
      mkdir -p "$HELD"
      started=$(for d in "$J"/*__*/; do [ -f "$d/config.json" ] && python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["task"]["path"].rsplit("/",1)[1])' "$d/config.json"; done)
      for b in "$TASKS"/*/; do
        name=$(basename "$b")
        echo "$started" | grep -qx "$name" && continue
        mv "$b" "$HELD/$name" && echo "$(date '+%FT%T%z') held (not started): $name" >> "$G"
      done
      echo "$(date '+%FT%T%z') running trials continue; held bundles go to a follow-up job at concurrency <= 3" >> "$G"
      [ "$verdict" = oom ] && echo "$(date '+%FT%T%z') OOM in the VM kernel log: trials running now are marked invalid and rerun" >> "$G"
      exit 0
    fi
  fi
  sleep 30
done
echo "$(date '+%FT%T%z') job finished without a trigger" >> "$G"
