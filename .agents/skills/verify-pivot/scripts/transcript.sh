#!/usr/bin/env bash
# Save a channel or thread as evidence: <run>/evidence/transcript-<name>.{json,txt}, oldest first, with reactions,
# reply targets and thread starts. Also prints the .txt.
#   transcript.sh <thread-or-channel-id> <name>
source "$(dirname "$0")/env.sh"
RUN="$(resolve_run)"
target="$1"; name="$2"
PIVOT_VERIFY_DRIVER="$DRIVER_BOT" AGENT_MESSENGER_CONFIG_DIR="$MESSENGER_DIR" node "$SKILL_DIR/scripts/messages.ts" "$target" > "$RUN/evidence/transcript-$name.json"
node -e '
  const [file, pivot] = process.argv.slice(1);
  for (const m of JSON.parse(require("fs").readFileSync(file, "utf8"))) {
    const who = m.author.id === pivot ? "PIVOT" : m.author.name;
    const extra = [
      ...m.reactions.map(r => `${r.emoji}x${r.count}`),
      ...(m.reply_to ? [`reply-to ${m.reply_to}`] : []),
      ...(m.thread ? [`thread ${m.thread.id} "${m.thread.name}" owner ${m.thread.owner_id === pivot ? "PIVOT" : m.thread.owner_id}`] : []),
    ].join("; ");
    console.log(`[${m.timestamp}] ${m.id} ${who}: ${m.content}${extra ? "  {" + extra + "}" : ""}`);
  }' "$RUN/evidence/transcript-$name.json" "$PIVOT_BOT" | tee "$RUN/evidence/transcript-$name.txt"
