# Shared settings for the verify-pivot scripts. Source it; do not run it.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
REAL_HOME="${PIVOT_VERIFY_REAL_HOME:-$HOME}"

# Launch copies the explicitly selected verification template for models and extensions.
DEV_CONFIG="${PIVOT_DEV_CONFIG:-}"
# The live (prod) instance's home: read only, only to refuse sharing its bot or channel, and to keep run
# directories out of it.
PROD_ROOT="${PIVOT_PROD_ROOT:-$REAL_HOME/.pivot}"
LIVE_CONFIG="${PIVOT_LIVE_CONFIG:-$PROD_ROOT/bot/config.json}"
# agent-messenger's store (bot tokens). The verify instance reads it in place; nothing is copied.
MESSENGER_DIR="${AGENT_MESSENGER_CONFIG_DIR:-$REAL_HOME/.config/agent-messenger}"

VERIFY_CHANNEL="${PIVOT_VERIFY_CHANNEL:-}"
PIVOT_BOT="${PIVOT_VERIFY_PIVOT_BOT:-}"
DRIVER_BOT="${PIVOT_VERIFY_DRIVER:-}"
# Runs live here. <run>/pivot is scratch (removed by stop.sh); <run>/evidence survives.
# Keep evidence outside the production home.
VERIFY_ROOT="${PIVOT_VERIFY_ROOT:-$REAL_HOME/.local/state/pivot/verify}"

require_discord_settings() {
  local key
  for key in PIVOT_VERIFY_CHANNEL PIVOT_VERIFY_PIVOT_BOT PIVOT_VERIFY_DRIVER; do
    if [[ ! "${!key:-}" =~ ^[1-9][0-9]*$ ]]; then
      echo "set $key to an explicit Discord ID" >&2
      return 1
    fi
  done
  if [[ "$DRIVER_BOT" == "$PIVOT_BOT" ]]; then
    echo "the driver and verify bots must be different" >&2
    return 1
  fi
  export AGENT_MESSENGER_CONFIG_DIR="$MESSENGER_DIR"
}

# Resolve the messenger by package, not by a deployment's chosen extension ID.
messenger_setting() {
  node -e '
    const [file, key] = process.argv.slice(1);
    const cfg = JSON.parse(require("fs").readFileSync(file, "utf8"));
    const entries = cfg.extensions ?? cfg.plugins ?? {};
    const matches = Object.values(entries).filter((entry) => entry?.package === "@pivot/extension-messenger");
    const value = matches[0]?.settings?.[key];
    if (matches.length !== 1 || typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
      console.error("expected one messenger entry with a Discord " + key + " in " + file);
      process.exit(1);
    }
    console.log(value);
  ' "$1" "$2"
}

check_isolation() {
  require_discord_settings || return 1
  [[ -f "$DEV_CONFIG" ]] || { echo "set PIVOT_DEV_CONFIG to a readable verification template" >&2; return 1; }
  local live_bot live_channel dev_channel
  live_bot="$(messenger_setting "$LIVE_CONFIG" botId)" || return 1
  live_channel="$(messenger_setting "$LIVE_CONFIG" channelId)" || return 1
  dev_channel="$(messenger_setting "$DEV_CONFIG" channelId)" || return 1
  [[ "$PIVOT_BOT" != "$live_bot" ]] || { echo "refusing to use the live bot for the verify host" >&2; return 1; }
  [[ "$VERIFY_CHANNEL" != "$live_channel" && "$VERIFY_CHANNEL" != "$dev_channel" ]] || {
    echo "refusing to use the live or template channel" >&2; return 1;
  }
}

check_run_discord_settings() {
  local run_channel run_bot
  run_channel="$(messenger_setting "$1/config.json" channelId)" || return 1
  run_bot="$(messenger_setting "$1/config.json" botId)" || return 1
  [[ "$run_channel" == "$VERIFY_CHANNEL" && "$run_bot" == "$PIVOT_BOT" ]] || {
    echo "the saved run does not match the configured verify channel and bot; select the matching run or start a new one" >&2
    return 1
  }
}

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
  if ps -p "$pid" -o command= 2>/dev/null | grep -qE "packages/host/src/(main|supervisor-cli)\.ts" \
     && ps eww -p "$pid" -o command= 2>/dev/null | grep -q "PIVOT_HOME=$run/pivot"; then
    echo "$pid"
  fi
}
