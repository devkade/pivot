#!/bin/bash
# Usage: mb-mirror.sh <local batch> <remote batch dir> <remote job dir> <terra-cap log> <done file> [remote]; BENCH_HOME locates the local batch; BENCH_REMOTE supplies the second bench host.
# Mirrors the first bench host's HOLD and STOP to the second bench host every 30 seconds, until the done file exists.
# STOP reaches only the trials of the remote job dir (stop-batch.sh, the job dir mb-run.sh writes); another batch on that host keeps running.
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
tools=$(dirname -- "${BASH_SOURCE[0]}")
local_batch=$1; remote_batch=$2; remote_job=$3; capout=$4; done_file=$5
remote=${6:-${BENCH_REMOTE:?set BENCH_REMOTE or pass a remote target}}
printf -v remote_hold '%q' "$remote_batch/HOLD"
held=""
while [ ! -e "$done_file" ]; do
  if [ -e "$B/bundles/$local_batch/HOLD" ]; then now=1; else now=0; fi
  if [ "$now" != "$held" ]; then
    if [ "$now" = 1 ]; then action='cp /dev/null'; else action='rm -f --'; fi
    ssh -o BatchMode=yes -- "$remote" "$action $remote_hold" || exit
    echo "$(date +%H:%M:%S) HOLD mirror -> $now"
    held=$now
  fi
  if grep -q '^STOP' "$capout" 2>/dev/null; then
    ssh -o BatchMode=yes -- "$remote" "bash -s -- $(printf '%q' "$remote_job")" < "$tools/stop-batch.sh" || exit
    echo "$(date +%H:%M:%S) STOP mirrored"
    exit 0
  fi
  sleep 30
done
