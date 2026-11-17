#!/bin/bash
# Runs one session in a bundle's `main` service. The model proxy listens on the host's loopback and refuses a request
# whose Host is not loopback, so socat gives Pivot a loopback port that forwards to the host.
set -u
socat TCP-LISTEN:10100,bind=127.0.0.1,fork,reuseaddr TCP:host.docker.internal:10100 &
out=/logs/agent/pivot
mkdir -p "$out"
cd /opt/pivot
# The session's limits come from /bench/session.json (the bundle wrote them from its items' budgets). PIVOT_TURN_LIMIT
# and PIVOT_WALL_MS override them for one run.
limits=()
[ -z "${PIVOT_TURN_LIMIT:-}" ] || limits+=(--turn-limit "$PIVOT_TURN_LIMIT")
[ -z "${PIVOT_WALL_MS:-}" ] || limits+=(--wall-ms "$PIVOT_WALL_MS")
node bench/pivot-run.ts \
  --script /bench/session.json \
  --config /opt/pivot/bench/harbor/pivot-config.json \
  --home /pivot-home \
  --out "$out" \
  "${limits[@]}"
# Once the session is over: the items' own collect hooks (make_bundle.py writes them; a bundle without any has an empty
# script), so what a verifier reads is built from the work as Pivot left it.
status=$?
bash /bench/collect.sh
exit $status
