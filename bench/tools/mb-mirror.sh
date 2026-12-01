#!/bin/bash
# Usage: mb-mirror.sh <local batch> <remote batch dir> <terra-cap log> <done file> [remote]; BENCH_HOME locates the local batch; BENCH_REMOTE supplies the second bench host.
# Mirrors the first bench host's HOLD and STOP to the second bench host every 30 seconds, until the done file exists.
B=${BENCH_HOME:-$HOME/.pivot-dev/bench}
local_batch=$1; remote_batch=$2; capout=$3; done_file=$4
remote=${5:-${BENCH_REMOTE:?set BENCH_REMOTE or pass a remote target}}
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
    ssh -o BatchMode=yes -- "$remote" 'for c in $(docker ps --format "{{.Names}}" | grep __env-main-1); do docker exec "$c" sh -c '"'"'for p in /proc/[0-9]*; do n=${p#/proc/}; [ "$n" = "$$" ] && continue; case "$(tr "\0" " " < $p/cmdline 2>/dev/null)" in node*pivot-run*) kill -TERM "$n";; esac; done'"'"'; done' || exit
    echo "$(date +%H:%M:%S) STOP mirrored"
    exit 0
  fi
  sleep 30
done
