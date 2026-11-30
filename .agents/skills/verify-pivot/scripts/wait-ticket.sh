#!/usr/bin/env bash
# Wait for a Ticket's result post, and show the Ticket's stage while waiting.
#   wait-ticket.sh <thread-id> <ticket-id> <after-message-id> [--timeout <seconds, default 1800>] [--interval <seconds, default 5>]
# <after-message-id>: only Pivot posts newer than it count. The thread's own id (the person's message) takes every post in it.
# Prints the result message as JSON (see messages.ts) and exits 0; on timeout prints the Ticket's stage and exits 1.
# A post before the Ticket ends can be a note or heartbeat, not the result. Poll the run's stage so
# a long wait or a timeout reports whether the Ticket is still working.
source "$(dirname "$0")/env.sh"
require_discord_settings
thread="$1"; ticket="$2"; after="$3"; shift 3
timeout=1800; interval=5
while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout) timeout="$2"; shift 2 ;;
    --interval) interval="$2"; shift 2 ;;
    *) echo "usage: wait-ticket.sh <thread-id> <ticket-id> <after-message-id> [--timeout s] [--interval s]" >&2; exit 2 ;;
  esac
done
[[ -n "$thread" && -n "$ticket" && -n "$after" ]] || { echo "usage: wait-ticket.sh <thread-id> <ticket-id> <after-message-id> [--timeout s] [--interval s]" >&2; exit 2; }

RUN="$(resolve_run)"
check_run_discord_settings "$RUN"
# `status` names a Ticket by its display id (`<slug>-<16 hex>`, or the bare id); `|| true` keeps a Ticket the snapshot
# does not list yet from ending the script under pipefail.
stage_of() {
  { PIVOT_HOME="$RUN/pivot" PIVOT_CONFIG="$RUN/config.json" npm --prefix "$REPO" run --silent status -w @pivot/host 2>/dev/null || true; } \
    | grep -m1 -E "^  ([a-z0-9-]+-)?$ticket  " | awk '{print $2}' || true
}

read_post() { # the newest Pivot post after <after-message-id>, as JSON
  node "$SKILL_DIR/scripts/messages.ts" "$thread" 2>/dev/null | node -e '
    const [bot, after] = process.argv.slice(1);
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      let msgs; try { msgs = JSON.parse(s); } catch { return; }
      const m = msgs.filter(m => m.author.id === bot && BigInt(m.id) > BigInt(after)).at(-1);
      if (m) console.log(JSON.stringify(m));
    });' "$PIVOT_BOT" "$after"
}

started=$(date +%s)
deadline=$(( started + timeout ))
stage="$(stage_of)"
echo "waiting: ticket $ticket is ${stage:-unknown}" >&2
next_report=$(( started + 60 ))
ended() { [[ -n "$1" && "$1" != open/* ]]; }
while :; do
  stage="$(stage_of)"
  if ended "$stage"; then
    # The result is sent before the Ticket's span ends; one more poll lets a relay still in flight land first.
    sleep "$interval"
    post="$(read_post || true)"
    if [[ -n "$post" ]]; then echo "ticket $ticket ended: $stage" >&2; echo "$post"; exit 0; fi
  fi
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
