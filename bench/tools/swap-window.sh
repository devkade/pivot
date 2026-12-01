#!/bin/bash
# Usage: swap-window.sh <stats.tsv> [limit MB]
# Lists every sample of a sampler file ($1) whose in-VM swap passed $2 MB (default 500), with the trials (main
# containers) running at that sample.
awk -F'\t' -v limit="${2:-500}" '
  $2=="vm" { split($3, a, " "); swap[$1] = a[6] }
  $2=="c" && $3 ~ /env-main-1$/ { sub(/__env-main-1$/, "", $3); running[$1] = running[$1] " " $3 }
  END { for (t in swap) if (swap[t] + 0 > limit) print t "\tswap=" swap[t] "MB\t" running[t] }
' "$1" | sort
