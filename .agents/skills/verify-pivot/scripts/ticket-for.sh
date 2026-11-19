#!/usr/bin/env bash
# Print the bare id of the Ticket whose Start Thread is the given message id, polling `status` until it exists.
#   ticket-for.sh <message-id> [--timeout <seconds, default 90>] [--interval <seconds, default 2>]
# A Ticket's thread has the id of the person's message that asked for the work (Discord opens the thread from that
# message), so the status snapshot's `start <thread>` line names the Ticket. Creating a Ticket posts nothing, so this is
# how a run learns the id the old `On it: ... (ticket <id>)` ack used to carry
# (.scratch/delivery/issues/04-remove-the-start-ack.md).
# Prints the bare 16-hex id, which is what wait-ticket.sh takes; prints nothing and exits 1 if the Ticket never appears.
source "$(dirname "$0")/env.sh"
mid="$1"; shift || true
timeout=90; interval=2
while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout) timeout="$2"; shift 2 ;;
    --interval) interval="$2"; shift 2 ;;
    *) echo "usage: ticket-for.sh <message-id> [--timeout s] [--interval s]" >&2; exit 2 ;;
  esac
done
[[ -n "$mid" ]] || { echo "usage: ticket-for.sh <message-id> [--timeout s] [--interval s]" >&2; exit 2; }

RUN="$(resolve_run)"
# `status` names a Ticket by its display id (`<slug>-<16 hex>`, or the bare id): take the last 16 characters, which is the
# id every other script wants. The `|| true` keeps a run whose status fails from ending this script under pipefail.
ticket_of() {
  { PIVOT_HOME="$RUN/pivot" npm --prefix "$REPO" run --silent status -w @pivot/host 2>/dev/null || true; } \
    | awk -v thread="discord:$mid" '
        /^  [^ ]/ { shown = $1 }
        $1 == "start" && index($0, "start " thread ";") > 0 { found = shown }
        END { if (found != "") print substr(found, length(found) - 15); else exit 1 }
      '
}

started=$(date +%s)
deadline=$(( started + timeout ))
while :; do
  ticket="$(ticket_of || true)"
  if [[ -n "$ticket" ]]; then echo "$ticket"; exit 0; fi
  if (( $(date +%s) >= deadline )); then
    echo "no Ticket names thread discord:$mid after ${timeout}s (status may lag a create by a few seconds: raise --timeout)" >&2
    exit 1
  fi
  sleep "$interval"
done
