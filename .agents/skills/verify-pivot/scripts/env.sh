# Shared settings for the verify-pivot scripts. Source it; do not run it.
# Every value can be overridden from the environment.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
REAL_HOME="${PIVOT_VERIFY_REAL_HOME:-$HOME}"

# The live instance's settings: read only, to copy providers, models and the bot id.
LIVE_CONFIG="${PIVOT_LIVE_CONFIG:-$REAL_HOME/.pivot/bot/config.json}"
LIVE_AUTH="${PIVOT_LIVE_AUTH:-$REAL_HOME/.pivot/bot/auth.json}"
# agent-messenger's store (bot tokens). The verify instance reads it in place; nothing is copied.
MESSENGER_DIR="${AGENT_MESSENGER_CONFIG_DIR:-$REAL_HOME/.config/agent-messenger}"

# #pivot-verify in ThrsNHK. Never the live instance's channel (#pivot-test); launch.sh refuses that.
VERIFY_CHANNEL="${PIVOT_VERIFY_CHANNEL:-1567571108138319872}"
# The "person": the second registered bot, ManDori. Pivot drops only its own bot's messages, so this one counts as a person.
DRIVER_BOT="${PIVOT_VERIFY_DRIVER:-1522155576123985950}"

# Runs live here. <run>/home is scratch (removed by stop.sh); <run>/evidence survives.
VERIFY_ROOT="${PIVOT_VERIFY_ROOT:-$REAL_HOME/.pivot/verify}"

json_get() { node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const r=process.argv[2].split(".").reduce((o,k)=>o?.[k],v); if(r===undefined)process.exit(1); console.log(r)' "$1" "$2"; }
PIVOT_BOT="${PIVOT_VERIFY_PIVOT_BOT:-$(json_get "$LIVE_CONFIG" plugins.discord.settings.botId)}"
LIVE_CHANNEL="$(json_get "$LIVE_CONFIG" plugins.discord.settings.channelId)"

# The run to act on: $PIVOT_VERIFY_RUN, else the newest run (the `current` link).
resolve_run() {
  local run="${PIVOT_VERIFY_RUN:-}"
  if [[ -z "$run" ]]; then run="$(readlink "$VERIFY_ROOT/current" 2>/dev/null || true)"; fi
  if [[ -z "$run" || ! -d "$run" ]]; then echo "no verify run; start one with launch.sh" >&2; return 1; fi
  echo "$run"
}

# Our node process for a run, or nothing. Checks the pid's command line and its HOME so a recycled pid is never touched.
run_pid() {
  local run="$1" pid
  pid="$(cat "$run/pid" 2>/dev/null || true)"
  [[ -n "$pid" ]] || return 0
  if ps -p "$pid" -o command= 2>/dev/null | grep -q "packages/host/src/main.ts" \
     && ps eww -p "$pid" -o command= 2>/dev/null | grep -q "HOME=$run/home"; then
    echo "$pid"
  fi
}
