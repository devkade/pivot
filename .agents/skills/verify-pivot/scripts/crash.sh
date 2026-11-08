#!/usr/bin/env bash
# SIGKILL the current run's host (only the pid this skill started) and keep its state, to test Recovery.
# Follow with launch.sh --restart.
source "$(dirname "$0")/env.sh"
RUN="$(resolve_run)"
pid="$(run_pid "$RUN")"
[[ -n "$pid" ]] || { echo "no running host for $RUN" >&2; exit 1; }
kill -KILL "$pid"
while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
echo "--- crash (SIGKILL pid $pid) $(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$RUN/evidence/host.log"
rm -f "$RUN/pid"
echo "killed pid $pid; state kept in $RUN/pivot"
