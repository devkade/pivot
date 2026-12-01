#!/bin/bash
# Copies the Pivot database out of every running dev-v1-fixrerun main container, runs gate-extract.ts on the copies and
# the finished trials, and writes results/dev-v1-fixrerun.live-<HHMM>.json plus a one-line-per-trial summary on stdout.
# Usage: fixrerun-live.sh <job dir>; BENCH_HOME locates the results directory.
set -euo pipefail
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
tools=$(dirname -- "${BASH_SOURCE[0]}")
J=${1:?job directory required}
L=$(mktemp -d)
for c in $(docker ps --format '{{.Names}}' | grep -- '__env-main-1'); do
  t=${c%__env-main-1}
  mkdir -p "$L/$t/agent/pivot"
  for f in pivot.sqlite pivot.sqlite-wal; do docker cp -q "$c:/pivot-home/bot/state/$f" "$L/$t/agent/pivot/" 2>/dev/null || true; done
done
out=$B/results/dev-v1-fixrerun.live-$(date +%H%M).json
jq -s 'add' <(node "$tools/gate-extract.ts" "$J") <(node "$tools/gate-extract.ts" "$L") > "$out"
rm -rf "$L"
echo "done=$(ls "$J"/*/result.json 2>/dev/null | wc -l | tr -d ' ') $out"
jq -r '.[] | .trial[0:42] + "  " + ([.events[] | if .kind=="review" then "rev:" + (.head | split(" ")[1]) + (if (.open|length) > 0 then "[" + (.open|join(",")) + "]" else "" end) elif .kind=="verdict" then (if .refused then "v:" + .verdict + "(REFUSED: " + (.result[0:90] | gsub("\n";" ")) + ")" else empty end) else "rep:" + .state + (if .refused then "(REFUSED: " + (.result | sub("^report [a-z]+ refused: ";"") | .[0:80]) + ")" else "" end) end] | join(" > "))' "$out"
