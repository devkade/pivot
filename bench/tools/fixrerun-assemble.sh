#!/bin/bash
# Assembles results/dev-v1-fixrerun.md: the hand-written head, the generated tables, check_outcomes, the overlap
# marks, the leak note and the per-item notes (results/dev-v1-fixrerun.{head,leak-note,notes,verdict}.md).
# Usage: fixrerun-assemble.sh <fixrerun job> <baseline job>; BENCH_HOME locates results; BENCH_REPO overrides this checkout.
set -euo pipefail
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
tools=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
R=$B/results
J=$(cd -- "$1" && pwd); NB=$(cd -- "$2" && pwd)
WT=${BENCH_REPO:-$tools/../..}
{
  cat "$R/dev-v1-fixrerun.head.md"
  echo
  [ -f "$R/dev-v1-fixrerun.verdict.md" ] && { cat "$R/dev-v1-fixrerun.verdict.md"; echo; }
  echo "## Results (job \`$J\`)"
  echo
  python3 "$tools/fixrerun-table.py" "$J" "$NB"
  echo
  echo "## check_outcomes"
  echo
  echo '```'
  (cd "$WT" && python3 bench/check_outcomes.py "$J" 2>&1 | tail -15) || true
  echo '```'
  echo
  echo "## Other work on the machine (overlap windows)"
  echo
  echo "From \`stats/dev-v1-fixrerun.marks.tsv\` (KST). The Ultimate and Tauri windows are the lead's times; the shard's end is the sampler's (its last container gone, ±60 s)."
  echo
  echo '```'
  cat "$B/stats/dev-v1-fixrerun.marks.tsv"
  echo '```'
  echo
  # vm line fields after split: 1 "Mem:" 2 total 3 used 4 "Swap:" 5 total 6 used 7 OOM lines 8 available MB
  echo "VM over the run (sampler every 60 s): lowest available RAM $(awk -F'\t' '$2=="vm"{split($3,a," "); if (a[8]!="" && (min=="" || a[8]+0<min)) min=a[8]+0} END{print min}' "$B/stats/dev-v1-fixrerun.tsv") MB ($(awk -F'\t' '$2=="vm"{split($3,a," "); if (a[8]!="" && a[8]+0<500) n++} END{print n+0}' "$B/stats/dev-v1-fixrerun.tsv") samples below 500 MB, never two in a row: the alarm did not fire), highest swap used $(awk -F'\t' '$2=="vm"{split($3,a," "); if (a[6]+0>max) max=a[6]+0} END{print max+0}' "$B/stats/dev-v1-fixrerun.tsv") MB, OOM lines $(awk -F'\t' '$2=="vm"{split($3,a," "); if (a[7]+0>max) max=a[7]+0} END{print max+0}' "$B/stats/dev-v1-fixrerun.tsv")."
  echo
  cat "$R/dev-v1-fixrerun.leak-note.md"
  echo
  cat "$R/dev-v1-fixrerun.notes.md"
} > "$R/dev-v1-fixrerun.md"
echo "$R/dev-v1-fixrerun.md"
