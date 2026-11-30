#!/usr/bin/env bash
# Run the artifact CLI tests; each fixture owns its HOME and launchctl shim.
source "$(dirname "$0")/env.sh"
[[ $# == 0 || ( $# == 1 && "$1" == all ) ]] || { echo 'usage: deploy-sandbox.sh [all]' >&2; exit 2; }
RUN="${PIVOT_ENVCHK_RUN:-$ENVCHK_ROOT/deploy-$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$RUN/evidence"
node --test "$REPO/scripts/pivot.test.ts" | tee "$RUN/evidence/deploy-summary.txt"
echo "evidence: $RUN/evidence/deploy-summary.txt"
