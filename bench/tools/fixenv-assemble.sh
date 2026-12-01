#!/bin/bash
# Assembles the fixed-environment report from the hand-written sections and generated tables.
# Usage: fixenv-assemble.sh <fixenv-table.py arguments>; BENCH_HOME locates results; BENCH_REPO overrides this checkout.
set -euo pipefail
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
tools=$(dirname -- "${BASH_SOURCE[0]}")
R=$B/results
python3 "$tools/fixenv-table.py" "$@" > "$R/oldgate-r-vs-rterra.tables.md"
cat "$R/fixed-env-baseline-and-terra.head.md" "$R/oldgate-r-vs-rterra.tables.md" "$R/fixed-env-baseline-and-terra.tail.md" > "$R/fixed-env-baseline-and-terra.md"
echo "$R/fixed-env-baseline-and-terra.md"
