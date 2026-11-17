#!/usr/bin/env bash
# Start an isolated Pivot host that watches #pivot-verify. Prints the run directory on its last line.
# Run directories live under the dev home (~/.pivot-dev/verify), never inside prod's ~/.pivot.
#   launch.sh             # a new run with an empty state; waits up to 90 s for "pivot: open"
#   launch.sh --restart   # start the host again on the current run's state (after crash.sh), as launchd would
#   PIVOT_VERIFY_PROMPTS=<dir> launch.sh   # seed the run's bot/AGENTS.md, agent/AGENTS.md and <dir>/project/AGENTS.md (fixtures/prompts)
source "$(dirname "$0")/env.sh"
restart=0; [[ "${1:-}" == "--restart" ]] && restart=1

[[ "$PIVOT_BOT" != "$LIVE_BOT" ]] || { echo "refusing: the verify bot is the live instance's bot ($LIVE_BOT)" >&2; exit 1; }
case "${VERIFY_ROOT%/}" in
  "$PROD_ROOT"|"$PROD_ROOT"/*) echo "refusing: VERIFY_ROOT ($VERIFY_ROOT) is inside prod's home; runs belong under the dev home ($REAL_HOME/.pivot-dev/verify)" >&2; exit 1;;
esac
[[ "$VERIFY_CHANNEL" != "$LIVE_CHANNEL" ]] || { echo "refusing: the verify channel is the live instance's channel ($LIVE_CHANNEL)" >&2; exit 1; }
[[ "$VERIFY_CHANNEL" != "$DEV_CHANNEL" ]] || { echo "refusing: the verify channel is the standing dev instance's channel ($DEV_CHANNEL)" >&2; exit 1; }
[[ -f "$DEV_CONFIG" ]] || { echo "missing $DEV_CONFIG (the dev settings to copy models and extensions from)" >&2; exit 1; }

# One verify instance at a time: two hosts on one channel would both answer.
mkdir -p "$VERIFY_ROOT"
for old in "$VERIFY_ROOT"/*/; do
  [[ -d "$old" ]] || continue
  pid="$(run_pid "${old%/}")"
  if [[ -n "$pid" ]]; then echo "refusing: verify run ${old%/} is still running (pid $pid); stop it with stop.sh" >&2; exit 1; fi
done
# A run started under another root watches the same channel too: an Executor's shell has its own HOME, so its runs
# land under its Ticket's directory (seen 2026-11-17: a host from a pivot-dev Ticket answered this channel's messages
# beside ours). Any live host whose PIVOT_HOME is a verify run counts.
for pid in $(pgrep -f "packages/host/src/(main|supervisor-cli)\.ts"); do
  home="$(ps eww -p "$pid" -o command= 2>/dev/null | tr ' ' '\n' | sed -n 's/^PIVOT_HOME=//p' | head -1)"
  case "$home" in
    */verify/*/pivot) echo "refusing: verify host pid $pid ($home) is still running and watches the same channel; stop it first" >&2; exit 1;;
  esac
done

if [[ $restart == 1 ]]; then
  RUN="$(resolve_run)"
  [[ -d "$RUN/pivot/bot" && -f "$RUN/config.json" ]] || { echo "refusing: $RUN has no state left (stop.sh removed it)" >&2; exit 1; }
  printf "restart=%s\nhead=%s\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(git -C "$REPO" rev-parse --short HEAD)" >> "$RUN/evidence/meta.txt"
  echo "--- restart $(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$RUN/evidence/host.log"
  opened_before="$(grep -c "pivot: open (attempt" "$RUN/evidence/host.log" || true)"
else
RUN="$VERIFY_ROOT/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$RUN/evidence" "$RUN/pivot/bot"
chmod 700 "$RUN/pivot" "$RUN/pivot/bot"

# Same models and extensions as the standing dev instance (providers are Pi's); another instance name and channel (the dev bot).
node -e '
  const fs = require("fs");
  const [src, dst, channel, bot] = process.argv.slice(1);
  const c = JSON.parse(fs.readFileSync(src, "utf8"));
  delete c.$schema;
  c.instance = "pivot-verify";
  // The standing dev project list must not leak into a run: a run has only the layers it is seeded with. Both names,
  // because a home written before the rename still says instructions.
  delete c.instructions;
  delete c.prompts;
  // The standing dev instance owns its port and tailnet. A run binds an ephemeral port and publishes nothing: start:direct
  // refuses server.tailscale (only the supervisor publishes it), and the dev port is already taken by the dev instance.
  delete c.server;
  c.extensions.discord.settings.channelId = channel;
  c.extensions.discord.settings.botId = bot;
  fs.writeFileSync(dst, JSON.stringify(c, null, 2));
' "$DEV_CONFIG" "$RUN/config.json" "$VERIFY_CHANNEL" "$PIVOT_BOT"
# Model logins are Pi's own (~/.pi/agent), read in place: no key lands in the run directory.

# The variable's older name, still read so a saved command keeps seeding the run.
if [[ -z "${PIVOT_VERIFY_PROMPTS:-}" && -n "${PIVOT_VERIFY_INSTRUCTIONS:-}" ]]; then
  echo "launch: PIVOT_VERIFY_INSTRUCTIONS is deprecated; use PIVOT_VERIFY_PROMPTS" >&2
  PIVOT_VERIFY_PROMPTS="$PIVOT_VERIFY_INSTRUCTIONS"
fi

if [[ -n "${PIVOT_VERIFY_PROMPTS:-}" ]]; then
  # One prompt file per role: Main reads bot/AGENTS.md, an Executor reads agent/AGENTS.md.
  [[ -f "$PIVOT_VERIFY_PROMPTS/bot/AGENTS.md" ]] && cp "$PIVOT_VERIFY_PROMPTS/bot/AGENTS.md" "$RUN/pivot/bot/AGENTS.md"
  if [[ -f "$PIVOT_VERIFY_PROMPTS/agent/AGENTS.md" ]]; then
    mkdir -p "$RUN/pivot/agent" && chmod 700 "$RUN/pivot/agent"
    cp "$PIVOT_VERIFY_PROMPTS/agent/AGENTS.md" "$RUN/pivot/agent/AGENTS.md"
  fi
  if [[ -d "$PIVOT_VERIFY_PROMPTS/project" ]]; then
    cp -R "$PIVOT_VERIFY_PROMPTS/project" "$RUN/pivot/project"
    node -e 'const fs=require("fs");const [p,d]=process.argv.slice(1);const c=JSON.parse(fs.readFileSync(p,"utf8"));c.prompts={projects:[d]};fs.writeFileSync(p,JSON.stringify(c,null,2))' "$RUN/config.json" "$RUN/pivot/project"
  fi
fi

{
  echo "run=$RUN"
  echo "started=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "head=$(git -C "$REPO" rev-parse --short HEAD)"
  echo "dirty=$(git -C "$REPO" status --porcelain | wc -l | tr -d ' ') files"
  echo "channel=$VERIFY_CHANNEL pivot_bot=$PIVOT_BOT driver_bot=$DRIVER_BOT"
} > "$RUN/evidence/meta.txt"
cp "$RUN/config.json" "$RUN/evidence/config.json"
opened_before=0
fi

cd "$REPO"
# PIVOT_VERIFY_SUPERVISOR=1 runs the host under the supervisor, as launchd does: changes to the checkout apply live.
entry=main; [[ -n "${PIVOT_VERIFY_SUPERVISOR:-}" ]] && entry=supervisor-cli
PIVOT_HOME="$RUN/pivot" PIVOT_CONFIG="$RUN/config.json" AGENT_MESSENGER_CONFIG_DIR="$MESSENGER_DIR" \
  nohup node "packages/host/src/$entry.ts" >> "$RUN/evidence/host.log" 2>&1 < /dev/null &
echo $! > "$RUN/pid"
ln -sfn "$RUN" "$VERIFY_ROOT/current"

for _ in $(seq 1 90); do
  if (( $(grep -c "pivot: open (attempt" "$RUN/evidence/host.log" || true) > opened_before )); then
    echo "ready: pid $(cat "$RUN/pid"), log $RUN/evidence/host.log"
    echo "$RUN"
    exit 0
  fi
  if ! kill -0 "$(cat "$RUN/pid")" 2>/dev/null; then
    echo "host exited before opening (exit 78 = settings/auth problem):" >&2
    tail -20 "$RUN/evidence/host.log" >&2
    exit 1
  fi
  sleep 1
done
echo "host did not open within 90 s; run stop.sh" >&2
tail -20 "$RUN/evidence/host.log" >&2
exit 1
