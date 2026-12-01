#!/bin/bash
# Second bench host: runs each bundle under bundles/<batch>/tasks as its own `harbor trial
# start` into the job directory $2, while fewer than $3 trial main containers run on this host, in name order; a bundle
# whose log is already in the job directory is skipped, so the runner can be restarted with another limit.
# A HOLD file, optionally mirrored from the first bench host, pauses new starts.
# Usage: mb-run.sh <batch> <job dir> <concurrency> [checkout]; BENCH_HOME locates bundles.
set -u
batch=$1; job=$2; conc=$3
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
tasks=$B/bundles/$batch/tasks
mkdir -p "$job"
export PYTHONPATH=${4:-$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)}
runner=(harbor)
if command -v caffeinate >/dev/null 2>&1; then runner=(caffeinate -ims harbor); fi
for bundle in $(ls "$tasks"); do
  [ -e "$job/$bundle.harbor.log" ] && continue
  while :; do
    alive=$(docker ps --format '{{.Names}}' | grep -c -- '__env-main-1$')
    [ "$alive" -lt "$conc" ] && [ ! -e "$B/bundles/$batch/HOLD" ] && break
    sleep 10
  done
  echo "$(date +%H:%M:%S) start $bundle"
  "${runner[@]}" trial start -p "$tasks/$bundle" -a bench.harbor.pivot_agent:PivotAgent --trials-dir "$job" > "$job/$bundle.harbor.log" 2>&1 &
  sleep 30
done
wait
echo "$(date +%H:%M:%S) second-host shard done"
