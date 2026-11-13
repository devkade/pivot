#!/bin/bash
# Shared settings for the verify-bench scripts. Sourced, not run.
REPO=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
BENCH_HOME=${PIVOT_BENCH_HOME:-$HOME/.pivot-dev/bench}
EVIDENCE_ROOT=${PIVOT_BENCH_EVIDENCE:-$BENCH_HOME/evidence}
PROXY_URL=${PIVOT_BENCH_PROXY:-http://127.0.0.1:10100/v1}
HARBOR_VERSION=0.25.0
# The model the runs use, as bench/harbor/pivot-config.json names it (provider opencodex).
BENCH_MODEL=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['models']['executor']['model'])" "$REPO/bench/harbor/pivot-config.json")

# The tag bench/harbor/build-main-image.sh gives this checkout: the commit, plus a hash of the diff and untracked files.
expected_tag() {
  local commit dirty
  commit=$(git -C "$REPO" rev-parse --short HEAD)
  dirty=$(cd "$REPO" && { git diff HEAD; git ls-files -o --exclude-standard | sort | xargs cat 2>/dev/null || true; } | shasum | cut -c1-8)
  echo "pivot-bench-main:$commit-$dirty"
}

# Harbor names each trial's Compose project after the trial directory (lowercase, [^a-z0-9_-] -> '-').
compose_project() {
  python3 -c "import re,sys; n=sys.argv[1].lower(); n=n if re.match(r'^[a-z0-9]', n) else '0'+n; print(re.sub(r'[^a-z0-9_-]', '-', n))" "$1"
}

# The Harbor job directory of a batch, from the run log run_batch.py appends to.
job_of() {
  python3 - "$BENCH_HOME/runs.jsonl" "$1" <<'PY'
import json, sys
job = ""
for line in open(sys.argv[1]):
    record = json.loads(line)
    if record.get("batch") == sys.argv[2] and record.get("job"):
        job = record["job"]
print(job)
PY
}
