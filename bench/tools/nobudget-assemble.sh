#!/bin/bash
# Assembles results/dev-v1-nobudget.md: the hand-written head, the generated tables, check_outcomes, the swap window,
# the tutanota note and the hand-written observations (results/dev-v1-nobudget.notes.md).
# Usage: nobudget-assemble.sh <mixed job dir> <nobudget-table.py reference options>; BENCH_HOME locates results; BENCH_REPO overrides this checkout.
set -euo pipefail
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
tools=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
JOB=$(cd -- "$1" && pwd); shift
R=$B/results
WT=${BENCH_REPO:-$tools/../..}
{
  cat "$R/dev-v1-nobudget.head.md"
  echo
  echo "## Results (job \`$JOB\`)"
  echo
  python3 "$tools/nobudget-table.py" "$JOB" "$@"
  echo
  echo "## check_outcomes"
  echo
  echo '```'
  (cd "$WT" && python3 bench/check_outcomes.py "$JOB" 2>&1 | tail -15) || true
  echo '```'
  echo
  echo "## Swap window"
  echo
  echo "Samples with in-VM swap above 500 MB, and the trials (bundle__trial) running at each; container names lose the \`--<arm>\` suffix when Harbor cuts them. VM kernel log: 0 OOM lines over the whole run (checked with --privileged; the sampler's OOM count before 04:30 read 0 regardless)."
  echo
  echo '```'
  bash "$tools/swap-window.sh" "$B/stats/dev-v1-nb.tsv" | awk -F'\t' 'NR==1{print "first: " $0} {last=$0} END{print "last:  " last; print NR " samples"}'
  echo '```'
  echo
  echo "Trials running at any sample of the window:"
  echo
  bash "$tools/swap-window.sh" "$B/stats/dev-v1-nb.tsv" | cut -f3 | tr ' ' '\n' | grep . | sort -u | sed 's/^/- /'
  echo
  cat "$R/dev-v1-nobudget.tutanota-note.md"
  echo
  [ -f "$R/dev-v1-nobudget.notes.md" ] && cat "$R/dev-v1-nobudget.notes.md"
} > "$R/dev-v1-nobudget.md"
echo "$R/dev-v1-nobudget.md"
