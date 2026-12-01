#!/bin/bash
# Usage: dforced-reruns.sh <remote checkout> <remote batch dir> <remote job dir> <remote run log> <remote guard log> <bundle>...; set BENCH_REMOTE and optionally BENCH_PROXY_USAGE.
# Reruns bundles serially on the second bench host after the first bench host's proxy has had no 5xx for 10 minutes.
set -eu
repo=${1:?remote checkout required}; batch=${2:?remote batch directory required}; job=${3:?remote job directory required}
run=${4:?remote run log required}; log=${5:?remote guard log required}; shift 5
: "${1:?at least one bundle required}" "${BENCH_REMOTE:?set BENCH_REMOTE to the second bench host}"
usage=${BENCH_PROXY_USAGE:-$HOME/.opencodex/usage.jsonl}
quiet() {
  python3 - "$usage" <<'PY'
import json, time, pathlib, sys
models = {"combo/deepseek-v4.1-flash", "openai-apikey/gpt-6.1-terra"}
now = time.time() * 1000
bad = 0
lines = pathlib.Path(sys.argv[1]).read_text().splitlines()[-3000:]
for l in lines:
    try: r = json.loads(l)
    except Exception: continue
    if r.get("model") in models and isinstance(r.get("status"), int) and r["status"] >= 500 and now - r["timestamp"] < 600_000:
        bad += 1
print(bad)
PY
}
printf -v run_arg '%q' "$run"
until ssh -- "$BENCH_REMOTE" "grep -q '^job:' $run_arg"; do sleep 30; done
for b in "$@"; do
  while [ "$(quiet)" != "0" ]; do sleep 60; done
  echo "$(date +%T) RERUN START $b"
  printf -v args '%q ' "$repo" "$batch" "$job" "$log" "$b"
  ssh -- "$BENCH_REMOTE" "bash -s -- $args" <<'REMOTE'
repo=$1; batch=$2; job=$3; log=$4; bundle=$5
echo "$(date '+%FT%T%z') proxy quiet 10 min; rerun $bundle started" >> "$log"
cd "$repo" || exit 1
runner=(harbor)
if command -v caffeinate >/dev/null 2>&1; then runner=(caffeinate -ims harbor); fi
PYTHONPATH=$PWD "${runner[@]}" trial start -p "$batch/tasks/$bundle" -a bench.harbor.pivot_agent:PivotAgent --trials-dir "$job" > "$job/$bundle.rerun.harbor.log" 2>&1
echo "$(date '+%FT%T%z') rerun $bundle ended exit=$?" >> "$log"
REMOTE
  echo "$(date +%T) RERUN END $b"
done
echo "RERUNS DONE"
