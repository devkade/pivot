#!/bin/bash
# Runs one session in a bundle's `main` service. The model proxy listens on the host's loopback and refuses a request
# whose Host is not loopback, so socat gives Pivot a loopback port that forwards to the host.
set -u
socat TCP-LISTEN:10100,bind=127.0.0.1,fork,reuseaddr TCP:host.docker.internal:10100 &
out=/logs/agent/pivot
mkdir -p "$out"
cd /opt/pivot
# Main's commands and the Executors' reads run in this container, so the files that describe the run (the session script
# with each item's source name, the collect hooks) are opened here and unlinked before Pivot starts: the runner reads the
# script through the inherited descriptor, and the hooks run from theirs afterwards. A root process can still reach them
# through /proc; this only takes them off the filesystem.
exec 3< /bench/session.json 4< /bench/collect.sh
rm -f /bench/session.json /bench/collect.sh
# The session's limits come from /bench/session.json (the bundle wrote them from its items' budgets). PIVOT_TURN_LIMIT
# and PIVOT_WALL_MS override them for one run.
limits=()
[ -z "${PIVOT_TURN_LIMIT:-}" ] || limits+=(--turn-limit "$PIVOT_TURN_LIMIT")
[ -z "${PIVOT_WALL_MS:-}" ] || limits+=(--wall-ms "$PIVOT_WALL_MS")
if [ -f /bench/review-round-snapshots ]; then
  limits+=(--review-round-snapshots)
  rm -f /bench/review-round-snapshots
fi
node bench/pivot-run.ts \
  --script /dev/fd/3 \
  --config /opt/pivot/bench/harbor/pivot-config.json \
  --home /pivot-home \
  --out "$out" \
  "${limits[@]}"
# Once the session is over: the items' own collect hooks (make_bundle.py writes them; a bundle without any has an empty
# script), so what a verifier reads is built from the work as Pivot left it.
status=$?
bash /dev/fd/4
exit $status
