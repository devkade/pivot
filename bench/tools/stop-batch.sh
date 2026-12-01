#!/bin/bash
# Usage: stop-batch.sh <batch dir>
# Sends TERM to the Pivot runner in each running trial main container of this batch only: a container belongs to the
# batch when its trial name (the container name without `__env-main-1`, then without Harbor's `__<id>` suffix) is a
# bundle under <batch dir>/tasks. Other batches' containers on the same host are left alone.
set -u
tasks=${1:?batch dir required}/tasks
[ -d "$tasks" ] || { echo "no tasks in $1" >&2; exit 1; }
own=$(ls -- "$tasks" | tr '[:upper:]' '[:lower:]')
for c in $(docker ps --format '{{.Names}}' | grep -- '__env-main-1$'); do
  trial=${c%__env-main-1}
  bundle=$(printf '%s' "${trial%__*}" | tr '[:upper:]' '[:lower:]')
  printf '%s\n' "$own" | grep -qxF -- "$bundle" || continue
  docker exec "$c" sh -c 'for p in /proc/[0-9]*; do n=${p#/proc/}; [ "$n" = "$$" ] && continue; case "$(tr "\0" " " < $p/cmdline 2>/dev/null)" in node*pivot-run*) kill -TERM "$n";; esac; done'
  echo "stopped $c"
done
