#!/usr/bin/env bash
# Stop the sandbox host this skill started, keep the evidence, delete the sandbox state.
source "$(dirname "$0")/env.sh"
RUN="$(resolve_run)"
pid="$(run_pid "$RUN")"
if [[ -n "$pid" ]]; then
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
fi
mkdir -p "$RUN/evidence/state"
cp -p "$RUN/pivot/bot/state/"*.sqlite* "$RUN/evidence/state/" 2>/dev/null || true
rm -rf "$RUN/pivot" "$RUN/scratch"
echo "stopped; evidence kept in $RUN/evidence"
