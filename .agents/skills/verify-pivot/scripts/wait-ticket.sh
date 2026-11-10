#!/usr/bin/env bash
# Wait for a Ticket's result post, and show the Ticket's stage while waiting.
#   wait-ticket.sh <thread-id> <ticket-id> <ack-message-id> [--timeout <seconds, default 1800>] [--interval <seconds, default 5>]
# Prints the result message as JSON (see messages.ts) and exits 0; on timeout prints the Ticket's stage and exits 1.
#
# Why it exists: on a slow model a Ticket can take half an hour, and a blind `wait-for.sh ... --timeout 600` says nothing
# until it times out (runs 20261110-101705 and -104850 lost 25 minutes to exactly that). This polls the thread, prints the
# stage from the run's own status every minute, and on timeout says what the Ticket still is instead of just "timed out".
source "$(dirname "$0")/env.sh"
thread="$1"; ticket="$2"; ack="$3"; shift 3
timeout=1800; interval=5
while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout) timeout="$2"; shift 2 ;;
    --interval) interval="$2"; shift 2 ;;
    *) echo "usage: wait-ticket.sh <thread-id> <ticket-id> <ack-message-id> [--timeout s] [--interval s]" >&2; exit 2 ;;
  esac
done
[[ -n "$thread" && -n "$ticket" && -n "$ack" ]] || { echo "usage: wait-ticket.sh <thread-id> <ticket-id> <ack-message-id> [--timeout s] [--interval s]" >&2; exit 2; }

RUN="$(resolve_run)"
stage_of() {
  PIVOT_HOME="$RUN/pivot" npm --prefix "$REPO" run --silent status -w @pivot/host 2>/dev/null \
    | grep -m1 "^  $ticket  " | awk '{print $2}'
}

read_post() { # the first Pivot post after the ack, as JSON
  PIVOT_VERIFY_DRIVER="$DRIVER_BOT" AGENT_MESSENGER_CONFIG_DIR="$MESSENGER_DIR" node "$SKILL_DIR/scripts/messages.ts" "$thread" 2>/dev/null | node -e '
    const [bot, after] = process.argv.slice(1);
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      let msgs; try { msgs = JSON.parse(s); } catch { return; }
      const m = msgs.find(m => m.author.id === bot && BigInt(m.id) > BigInt(after));
      if (m) console.log(JSON.stringify(m));
    });' "$PIVOT_BOT" "$ack"
}

started=$(date +%s)
deadline=$(( started + timeout ))
stage="$(stage_of)"
echo "waiting: ticket $ticket is ${stage:-unknown}" >&2
next_report=$(( started + 60 ))
while :; do
  post="$(read_post || true)"
  if [[ -n "$post" ]]; then echo "$post"; exit 0; fi
  now=$(date +%s)
  if (( now >= deadline )); then
    stage="$(stage_of)"
    echo "timed out after ${timeout}s; ticket $ticket is ${stage:-unknown} (a Ticket still working is not a failure: raise --timeout, or read the thread)" >&2
    exit 1
  fi
  if (( now >= next_report )); then
    stage="$(stage_of)"
    echo "still working after $(( now - started ))s: ticket $ticket is ${stage:-unknown}" >&2
    next_report=$(( now + 60 ))
  fi
  sleep "$interval"
done
