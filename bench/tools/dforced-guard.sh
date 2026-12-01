#!/bin/bash
# Usage: dforced-guard.sh <stats.tsv> <batch dir> <log> <run_batch log>
# Guards the D-forced pool on the second bench host against high swap, low memory or disk, and (where pmset is available)
# a battery under 20% and discharging. HOLD pauses new trials; only a battery HOLD is lifted automatically.
S=$1; B=$2; G=$3; RUN=$4
echo "$(date '+%FT%T%z') guard armed: swap > 4500 MB or avail < 700 MB in 2 consecutive VM samples, or disk < 8 GB" >> "$G"
last=""; batt_at=0
while ! grep -q '^job:' "$RUN" 2>/dev/null; do
  batt=""
  if command -v pmset >/dev/null 2>&1; then batt=$(pmset -g batt | awk -F'\t' 'NR==2{print $2}'); fi
  pct=$(echo "$batt" | grep -o '^[0-9]*')
  now=$(date +%s)
  if [ $((now - batt_at)) -ge 900 ]; then echo "$(date '+%FT%T%z') battery: $batt" >> "$G"; batt_at=$now; fi
  free_gb=$(df -Pk "$HOME" | awk 'NR==2{print int($4 / 1048576)}')
  sample=$(awk -F'\t' '$2=="vm"' "$S" 2>/dev/null | tail -2)
  verdict=""
  [ -n "$free_gb" ] && [ "$free_gb" -lt 8 ] && verdict="disk ${free_gb} GB free"
  [ -z "$verdict" ] && [ -n "$pct" ] && [ "$pct" -lt 20 ] && echo "$batt" | grep -q discharging && verdict="battery $pct% discharging"
  if [ -z "$verdict" ] && [ "$sample" != "$last" ] && [ "$(echo "$sample" | wc -l)" -eq 2 ]; then
    last=$sample
    verdict=$(echo "$sample" | awk '{n++; avail=$NF; swap=$(NF-2); oom=$(NF-1); if (swap > 4500 || avail < 700) bad++; if (oom > 0) o++} END {if (o) print "oom"; else if (bad == 2) print "memory"}')
  fi
  if [ -n "$verdict" ] && [ ! -e "$B/HOLD" ]; then
    echo "$verdict" > "$B/HOLD"
    echo "$(date '+%FT%T%z') HOLD ($verdict); samples: $(echo "$sample" | tr '\t\n' ' ;') disk ${free_gb} GB" >> "$G"
  fi
  if [ -e "$B/HOLD" ] && grep -q '^battery' "$B/HOLD" && [ -n "$batt" ] && ! echo "$batt" | grep -q discharging; then
    rm -f "$B/HOLD"
    echo "$(date '+%FT%T%z') RESUME (battery HOLD lifted, power: $batt)" >> "$G"
  fi
  sleep 30
done
echo "$(date '+%FT%T%z') job finished" >> "$G"
