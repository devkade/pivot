#!/usr/bin/env bash
# Wait until Pivot's bot posts a message matching a regex in a channel or thread, newer than an optional message id.
#   wait-for.sh <thread-or-channel-id> <regex> [--after <message-id>] [--timeout <seconds, default 300>]
# Prints the matching message as JSON (see messages.ts); exits 1 on timeout.
# Pivot's thread for a Ticket has the id of the message that asked for it.
source "$(dirname "$0")/env.sh"
target="$1"; regex="$2"; shift 2
after=0; timeout=300; grace=60
while [[ $# -gt 0 ]]; do
  case "$1" in --after) after="$2"; shift 2 ;; --timeout) timeout="$2"; shift 2 ;; --grace) grace="$2"; shift 2 ;; *) echo "unknown $1" >&2; exit 2 ;; esac
done
# Fail fast when the target is not a channel or thread: a top-level question is answered in the channel, so waiting on the
# question's own id (a message inside the channel, not a thread) used to burn the whole timeout in silence (run
# 20261110-104850 lost 180 s that way).
# The thread a Ticket opens has the id of the person's message, and it appears a moment after the message is posted, so a
# readable target is not required on the first attempt: wait up to --grace (default 60 s) for it to exist. A top-level
# question's id never becomes a thread, so after the grace the wait fails with the hint instead of burning the timeout.
probe_deadline=$(( $(date +%s) + grace ))
while :; do
  probe="$(PIVOT_VERIFY_DRIVER="$DRIVER_BOT" AGENT_MESSENGER_CONFIG_DIR="$MESSENGER_DIR" node "$SKILL_DIR/scripts/messages.ts" "$target" 1 2>&1 >/dev/null)" && break
  if (( $(date +%s) >= probe_deadline )); then
    echo "cannot read $target after ${grace}s: ${probe:-unknown error}" >&2
    echo "$target is not a channel or thread. Wait on the channel id for a top-level answer; a Ticket's thread has the id of the message that asked for it." >&2
    exit 2
  fi
  sleep 2
done
deadline=$(( $(date +%s) + timeout ))
while :; do
  hit="$(PIVOT_VERIFY_DRIVER="$DRIVER_BOT" AGENT_MESSENGER_CONFIG_DIR="$MESSENGER_DIR" node "$SKILL_DIR/scripts/messages.ts" "$target" 2>/dev/null | node -e '
    const [bot, re, after] = process.argv.slice(1);
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      let msgs; try { msgs = JSON.parse(s); } catch { return; }
      const m = msgs.find(m => m.author.id === bot && BigInt(m.id) > BigInt(after) && new RegExp(re, "s").test(m.content ?? ""));
      if (m) console.log(JSON.stringify(m));
    });' "$PIVOT_BOT" "$regex" "$after" || true)"
  if [[ -n "$hit" ]]; then echo "$hit"; exit 0; fi
  if (( $(date +%s) >= deadline )); then echo "timed out after ${timeout}s waiting for /$regex/ from Pivot in $target" >&2; exit 1; fi
  sleep 5
done
