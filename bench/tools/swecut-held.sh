#!/bin/bash
# Runs the bundles the memory guard held back (bundles/dev-v1-swecut/held) as a follow-up Harbor job at concurrency 3,
# once the dev-v1-swecut job has ended, with the same agent and the same bundles; records it in runs.jsonl and in
# dev-v1-swecut.launch.txt.
# Usage: swecut-held.sh [checkout]; BENCH_HOME locates the batch and logs.
set -u
B=$(cd -- "${BENCH_HOME:-$HOME/.pivot-dev/bench}" && pwd) || exit
L=$B/dev-v1-swecut.launch.txt
until grep -q '^job:' "$B/dev-v1-swecut.log"; do sleep 30; done
name=dev-v1-swecut-held
job="$(date '+%Y-%m-%d__%H-%M-%S')__$name"
{ echo "held follow-up START $(date '+%Y-%m-%dT%H:%M:%S%z') job $job concurrency 3, bundles: $(ls "$B/bundles/dev-v1-swecut/held" | tr '\n' ' ')"
  echo "  containers at start: $(docker ps --format '{{.Names}}' | tr '\n' ' ')"; } >> "$L"
cd -- "${1:-$(dirname -- "${BASH_SOURCE[0]}")/../..}" || exit
PYTHONPATH=$PWD harbor run -p "$B/bundles/dev-v1-swecut/held" -a bench.harbor.mixed_agent:MixedAgent -n 3 -o "$B/jobs" --job-name "$job" > "$B/$name.log" 2>&1
rc=$?
python3 - "$B" "$job" "$rc" <<'PY'
import json, sys, time
from pathlib import Path
bench, job, rc = Path(sys.argv[1]), sys.argv[2], int(sys.argv[3])
base = [json.loads(l) for l in (bench / "runs.jsonl").read_text().splitlines() if '"dev-v1-swecut"' in l][-1]
rec = {**base, "batch": "dev-v1-swecut-held", "held_from": "dev-v1-swecut", "concurrency": 3, "bundles": str(bench / "bundles/dev-v1-swecut/held"),
       "job": str(bench / "jobs" / job), "harbor_exit": rc, "finished": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
with open(bench / "runs.jsonl", "a") as f:
    f.write(json.dumps(rec) + "\n")
PY
echo "held follow-up END $(date '+%Y-%m-%dT%H:%M:%S%z') harbor exit $rc" >> "$L"
echo "job: $B/jobs/$job"
