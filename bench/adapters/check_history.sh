#!/bin/sh
# usage: check_history.sh <image> [workdir]
# Fails unless the image's repository holds exactly one commit and `git rev-list --all` reaches only it.
set -eu
image=${1:?usage: check_history.sh <image> [workdir]}
workdir=${2:-/app}
out=$(docker run --rm --platform=linux/amd64 --entrypoint sh "$image" -c "cd $workdir && git log --oneline | wc -l && git rev-list --all | wc -l && git for-each-ref")
printf '%s\n' "$out"
log=$(printf '%s\n' "$out" | sed -n 1p | tr -d ' ')
all=$(printf '%s\n' "$out" | sed -n 2p | tr -d ' ')
if [ "$log" = 1 ] && [ "$all" = 1 ]; then echo "ok: $image has one commit"; else echo "FAIL: $image log=$log rev-list-all=$all" >&2; exit 1; fi
