#!/usr/bin/env bash
# Stop the verify host this skill started, keep the evidence, remove the scratch home.
#   stop.sh                       # the current run
#   PIVOT_VERIFY_RUN=<dir> stop.sh
source "$(dirname "$0")/env.sh"
RUN="$(resolve_run)"
pid="$(run_pid "$RUN")"
if [[ -n "$pid" ]]; then
  kill -TERM "$pid"
  for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  if kill -0 "$pid" 2>/dev/null; then echo "pid $pid ignored SIGTERM for 30 s; sending SIGKILL" >&2; kill -KILL "$pid"; fi
  echo "stopped pid $pid"
else
  echo "no running host for $RUN"
fi
rm -f "$RUN/pid"

# State and the Executor's work are proof of side effects: copy them into evidence before the scratch home goes.
if [[ -d "$RUN/home/.pivot" ]]; then
  mkdir -p "$RUN/evidence/state"
  cp -p "$RUN/home/.pivot/bot/"*.sqlite* "$RUN/evidence/state/" 2>/dev/null || true
  if [[ -d "$RUN/home/.pivot/agent/work" ]]; then cp -Rp "$RUN/home/.pivot/agent/work" "$RUN/evidence/work"; fi
fi
rm -rf "$RUN/home" "$RUN/config.json"
echo "evidence kept in $RUN/evidence:"
ls "$RUN/evidence"
