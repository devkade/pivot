#!/bin/bash
# run.sh <batch-name> <items.json> <count> <seed> [more run_batch.py flags...]
# Runs one batch through Pivot on this checkout's exact image (never :latest, which another session may rebuild), then
# writes the proof into $EVIDENCE_ROOT/<batch-name>/: the run record, report.py's numbers and the per-trial audit.
set -euo pipefail
source "$(dirname "$0")/env.sh"
[ $# -ge 4 ] || { sed -n '2,4p' "$0" >&2; exit 2; }
name=$1 items=$2 count=$3 seed=$4
shift 4
evidence="$EVIDENCE_ROOT/$name"
[ ! -e "$evidence" ] || { echo "run: $evidence exists; pick a new batch name" >&2; exit 2; }
tag=$(expected_tag)
docker image inspect "$tag" >/dev/null 2>&1 || { echo "run: image $tag missing; run launch.sh first" >&2; exit 1; }
mkdir -p "$evidence"
cd "$REPO"
set +e
python3 bench/run_batch.py --items "$items" --count "$count" --seed "$seed" --name "$name" --main-image "$tag" "$@" 2>&1 | tee "$evidence/run_batch.log"
status=${PIPESTATUS[0]}
set -e
job=$(job_of "$name")
if [ -z "$job" ] || [ ! -d "$job" ]; then
  echo "run: no Harbor job recorded for $name (run_batch exit $status); see $evidence/run_batch.log" >&2
  exit 1
fi
grep "\"batch\": \"$name\"" "$BENCH_HOME/runs.jsonl" | tail -1 > "$evidence/run.json"
python3 bench/report.py "$job" --json "$evidence/report.json" | tee "$evidence/report.txt"
python3 "$(dirname "$0")/trial.py" "$job" --json "$evidence/trials.jsonl" > "$evidence/trials.txt"
echo "job: $job"
echo "evidence: $evidence"
