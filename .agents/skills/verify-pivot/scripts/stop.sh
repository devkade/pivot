#!/usr/bin/env bash
# Stop the verify host this skill started, keep the evidence, remove the scratch state.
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

# State and the Executor's work are proof of side effects: copy them into evidence before the scratch state goes.
if [[ -d "$RUN/pivot" ]]; then
  mkdir -p "$RUN/evidence/state"
  cp -p "$RUN/pivot/bot/state/"*.sqlite* "$RUN/evidence/state/" 2>/dev/null || true
  if [[ -d "$RUN/pivot/agent/tickets" ]]; then cp -Rp "$RUN/pivot/agent/tickets" "$RUN/evidence/work"; fi
  if [[ -d "$RUN/pivot/agent/work" ]]; then cp -Rp "$RUN/pivot/agent/work" "$RUN/evidence/work-legacy"; fi
fi
rm -rf "$RUN/pivot" "$RUN/config.json"
echo "evidence kept in $RUN/evidence:"
ls "$RUN/evidence"
