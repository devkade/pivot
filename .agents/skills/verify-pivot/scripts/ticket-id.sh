#!/usr/bin/env bash
# Wait until a Ticket has started in a thread and print its id (16 hex), read from the run's `status`.
#   ticket-id.sh <thread-id> [--timeout <seconds, default 180>]
# Pivot posts no fixed line when a Ticket opens: Main's own reply is the thread's first message, in its own words.
source "$(dirname "$0")/env.sh"
thread="${1:-}"; shift || true
timeout=180
while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout) timeout="$2"; shift 2 ;;
    *) echo "usage: ticket-id.sh <thread-id> [--timeout s]" >&2; exit 2 ;;
  esac
done
[[ -n "$thread" ]] || { echo "usage: ticket-id.sh <thread-id> [--timeout s]" >&2; exit 2; }
RUN="$(resolve_run)"
deadline=$(( $(date +%s) + timeout ))
while :; do
  id="$({ PIVOT_HOME="$RUN/pivot" PIVOT_CONFIG="$RUN/config.json" npm --prefix "$REPO" run --silent status -w @pivot/host 2>/dev/null || true; } | node "$SKILL_DIR/scripts/ticket-of.ts" "$thread" || true)"
  if [[ -n "$id" ]]; then echo "$id"; exit 0; fi
  (( $(date +%s) >= deadline )) && { echo "no Ticket started in thread $thread after ${timeout}s" >&2; exit 1; }
  sleep 3
done
