# Shared settings for the verify-pivot scripts. Source it; do not run it.
# Every value can be overridden from the environment.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
REAL_HOME="${PIVOT_VERIFY_REAL_HOME:-$HOME}"

# The standing dev instance's settings (~/.pivot-dev): read only, copied into each run for models and extensions.
DEV_CONFIG="${PIVOT_DEV_CONFIG:-$REAL_HOME/.pivot-dev/bot/config.json}"
# The live (prod) instance's home: read only, only to refuse sharing its bot or channel, and to keep run
# directories out of it.
PROD_ROOT="${PIVOT_PROD_ROOT:-$REAL_HOME/.pivot}"
LIVE_CONFIG="${PIVOT_LIVE_CONFIG:-$PROD_ROOT/bot/config.json}"
# agent-messenger's store (bot tokens). The verify instance reads it in place; nothing is copied.
MESSENGER_DIR="${AGENT_MESSENGER_CONFIG_DIR:-$REAL_HOME/.config/agent-messenger}"

# #pivot-verify. Never the live or the standing dev instance's channel; launch.sh refuses both.
VERIFY_CHANNEL="${PIVOT_VERIFY_CHANNEL:-1567571108138319872}"
# The "person": the second registered bot, ManDori. Pivot drops only its own bot's messages, so this one counts as a person.
DRIVER_BOT="${PIVOT_VERIFY_DRIVER:-1522155576123985950}"

# Runs live here. <run>/pivot is scratch (removed by stop.sh); <run>/evidence survives.
# Under the dev home, never inside prod's ~/.pivot: a run directory is evidence, not instance state, and prod's
# home must gain nothing from a verification (layout issue 04). launch.sh refuses a root inside $PROD_ROOT.
VERIFY_ROOT="${PIVOT_VERIFY_ROOT:-$REAL_HOME/.pivot-dev/verify}"

json_get() { node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const r=process.argv[2].split(".").reduce((o,k)=>o?.[k],v); if(r===undefined)process.exit(1); console.log(r)' "$1" "$2"; }
# The verify host runs as the dev bot (pivot-dev), not the live bot, so two hosts never share a gateway session.
PIVOT_BOT="${PIVOT_VERIFY_PIVOT_BOT:-1503647432913846372}"
# A deployment that has not been upgraded yet still holds its entries under the old `extensions` key, so an entry is read
# from whichever of the two the file has. A run's own copy is migrated by launch.sh and always has `extensions`.
entry_get() { json_get "$1" "extensions.$2" 2>/dev/null || json_get "$1" "extensions.$2"; }
# The entry id naming the messenger extension is a deployment's own choice (issue 02 made it configurable), so
# find it by the package it loads, not the fixed id `discord`; fail loudly when no entry runs the messenger.
messenger_entry_id() {
  node -e '
    const cfg = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const extensions = cfg.extensions ?? cfg.plugins ?? {};
    const id = Object.keys(extensions).find((k) => extensions[k]?.package === "@pivot/extension-messenger");
    if (!id) { console.error("no @pivot/extension-messenger entry in " + process.argv[1]); process.exit(1); }
    console.log(id);
  ' "$1"
}
LIVE_MESSENGER="$(messenger_entry_id "$LIVE_CONFIG")"
DEV_MESSENGER="$(messenger_entry_id "$DEV_CONFIG")"
LIVE_BOT="$(entry_get "$LIVE_CONFIG" "$LIVE_MESSENGER.settings.botId")"
LIVE_CHANNEL="$(entry_get "$LIVE_CONFIG" "$LIVE_MESSENGER.settings.channelId")"
DEV_CHANNEL="$(entry_get "$DEV_CONFIG" "$DEV_MESSENGER.settings.channelId")"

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
