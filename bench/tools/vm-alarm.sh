#!/bin/bash
# Usage: vm-alarm.sh <stats.tsv>
# Checks the sampler file $1 every 60 s and prints one ALARM line when the Docker VM's available RAM is below 500 MB in
# two consecutive samples, its swap passes 5300 MB, or its kernel log shows an OOM; then exits.
stats=$1
while :; do
  last=$(awk -F'\t' '$2=="vm" && NF>=3 {split($3, a, " "); if (a[8] != "") print $1, a[6], a[7], a[8]}' "$stats" | tail -2)
  verdict=$(echo "$last" | awk '
    { n++; swap = $2; oom = $3; if ($4 < 500) low++ }
    END {
      if (oom > 0) print "OOM in VM kernel log: " oom " lines"
      else if (swap > 5300) print "swap " swap " MB > 5300"
      else if (n == 2 && low == 2) print "available RAM < 500 MB in 2 consecutive samples"
    }')
  if [ -n "$verdict" ]; then
    echo "ALARM $(date +%H:%M) $verdict | last samples: $(echo "$last" | tr '\n' ';')"
    exit 0
  fi
  sleep 60
done
