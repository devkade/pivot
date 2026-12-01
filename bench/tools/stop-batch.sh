#!/bin/bash
# Usage: stop-batch.sh <job dir>
# Sends TERM to the Pivot runner in each running trial main container of this job only: a container belongs to it when
# its trial name (the container name without `__env-main-1`) is a trial directory in <job dir>. Trial names carry
# Harbor's unique `__<id>` suffix, so another batch on the same host, even one built from the same bundles, is left alone.
set -u
job=${1:?job dir required}
[ -d "$job" ] || { echo "no job dir $job" >&2; exit 1; }
own=$(cd -- "$job" && for d in *__*; do [ -d "$d" ] && printf '%s\n' "$d"; done | tr '[:upper:]' '[:lower:]')
for c in $(docker ps --format '{{.Names}}' | grep -- '__env-main-1$'); do
  trial=$(printf '%s' "${c%__env-main-1}" | tr '[:upper:]' '[:lower:]')
  printf '%s\n' "$own" | grep -qxF -- "$trial" || continue
  docker exec "$c" sh -c 'for p in /proc/[0-9]*; do n=${p#/proc/}; [ "$n" = "$$" ] && continue; case "$(tr "\0" " " < $p/cmdline 2>/dev/null)" in node*pivot-run*) kill -TERM "$n";; esac; done'
  echo "stopped $c"
done
