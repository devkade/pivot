#!/usr/bin/env bash
# Post as the driver bot in the verify channel or its threads. Mentions Pivot unless --plain. Prints the message id.
#   say.sh [--in <thread-or-channel-id>] [--plain] [--reply <message-id>] <text>
source "$(dirname "$0")/env.sh"
require_discord_settings
RUN="$(resolve_run)"
check_run_discord_settings "$RUN"
target="$VERIFY_CHANNEL"; mention=1; extra=()
while [[ $# -gt 1 ]]; do
  case "$1" in
    --in) target="$2"; shift 2 ;;
    --plain) mention=0; shift ;;
    --reply) extra+=(--reply "$2"); shift 2 ;;
    *) break ;;
  esac
done
text="$1"
[[ $mention == 1 ]] && text="<@$PIVOT_BOT> $text"
out="$(agent-discordbot --bot "$DRIVER_BOT" message send "$target" "$text" "${extra[@]+"${extra[@]}"}")"
id="$(echo "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const m=JSON.parse(s); if(!m.id){console.error(s);process.exit(1)} console.log(m.id)})')"
printf '{"at":"%s","target":"%s","id":"%s","text":%s}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$target" "$id" "$(node -e 'console.log(JSON.stringify(process.argv[1]))' "$text")" >> "$RUN/evidence/actions.jsonl"
echo "$id"
