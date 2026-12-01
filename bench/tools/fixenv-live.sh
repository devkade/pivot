#!/bin/bash
# Usage: fixenv-live.sh <job dir> <trial count> [every seconds] [terra start]; BENCH_HOME sets the snapshot and stats directory; BENCH_PROXY_USAGE overrides the usage log.
# Writes a snapshot every 600 seconds by default; an epoch-ms or ISO start enables the terra token total.
# Exits once every trial has a result.json.
job=$1; total=$2; every=${3:-600}; terra_since=${4:-}
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
tools=$(dirname -- "${BASH_SOURCE[0]}")
batch=${job##*__}
out=$B/$batch.live.txt
while :; do
  done_n=$(ls "$job"/*/result.json 2>/dev/null | wc -l | tr -d ' ')
  {
    echo "$(date +%H:%M) $batch: $done_n/$total done"
    for r in "$job"/*/result.json; do
      [ -f "$r" ] || continue
      d=$(dirname "$r"); rw=$(cat "$d/verifier/reward.json" 2>/dev/null | tr -d '\n ' | cut -c1-40)
      echo "  done $(basename "$d") reward=${rw:-none}"
    done
    for c in $(docker ps --format '{{.Names}}' | grep -- '__env-main-1'); do
      last=$(docker exec "$c" node -e '
        const {DatabaseSync}=require("node:sqlite");
        try { const db=new DatabaseSync("/pivot-home/bot/state/pivot.sqlite",{readOnly:true});
          let ts=0; for (const r of db.prepare("select record from entries order by rowid desc limit 20").all()) { const m=(JSON.parse(r.record).model||[])[0]; if (m && m.timestamp>ts) ts=m.timestamp; }
          const n=db.prepare("select count(*) n from entries").get().n;
          console.log(n, ts ? Math.round((Date.now()-ts)/60000) : "-"); } catch { console.log("- -"); }' 2>/dev/null)
      set -- $last
      flag=""; [ "${2:-}" != "-" ] && [ "${2:-0}" -ge 30 ] 2>/dev/null && flag=" STALL"
      echo "  running ${c%__env-main-1} entries=${1:-?} last-entry=${2:-?}m ago$flag"
    done
    echo "  vm $(awk -F'\t' '$2=="vm"' "$B/stats/fixenv.tsv" | tail -1 | cut -f3)"
    if [ -n "$terra_since" ]; then echo "  $(python3 "$tools/terra-usage.py" --since "$terra_since")"; fi
  } > "$out.tmp" && mv "$out.tmp" "$out"
  stalls=$(grep ' STALL' "$out" | sed 's/^  running //;s/ entries.*ago//' | tr '\n' ' ')
  [ -n "$stalls" ] && echo "STALL $(date +%H:%M) $stalls"
  cat "$out" | head -1
  [ "$done_n" -ge "$total" ] && exit 0
  sleep "$every"
done
