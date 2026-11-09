# Shared settings for the verify-environments scripts. Source it; do not run it.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
REAL_HOME="${PIVOT_ENVCHK_REAL_HOME:-$HOME}"

# Runs live here. <run>/pivot (the sandbox PIVOT_HOME) and <run>/scratch are removed by stop.sh; <run>/evidence survives.
# Under the dev home, never inside prod's ~/.pivot: a run directory is evidence, not instance state, and prod's
# home must gain nothing from a verification (layout issue 04). launch.sh refuses a root inside $PROD_ROOT.
ENVCHK_ROOT="${PIVOT_ENVCHK_ROOT:-$REAL_HOME/.pivot-dev/verify-env}"

# The real prod instance. Read only: names are listed before and after, never opened or written.
PROD_ROOT="${PIVOT_PROD_ROOT:-$REAL_HOME/.pivot}"
PROD_BOT="$PROD_ROOT/bot"
PROD_AGENT="$PROD_ROOT/agent"

resolve_run() {
  local run="${PIVOT_ENVCHK_RUN:-}"
  if [[ -z "$run" ]]; then run="$(readlink "$ENVCHK_ROOT/current" 2>/dev/null || true)"; fi
  if [[ -z "$run" || ! -d "$run" ]]; then echo "no run; start one with launch.sh" >&2; return 1; fi
  echo "$run"
}

# Our host pid for a run, or nothing. Checks the command line and PIVOT_HOME so a recycled pid is never touched.
run_pid() {
  local run="$1" pid
  pid="$(cat "$run/pid" 2>/dev/null || true)"
  [[ -n "$pid" ]] || return 0
  if ps -p "$pid" -o command= 2>/dev/null | grep -q "packages/host/src/main.ts" \
     && ps eww -p "$pid" -o command= 2>/dev/null | grep -q "PIVOT_HOME=$run/pivot"; then
    echo "$pid"
  fi
}

PASS=0; FAIL=0
# assert <description> <command...>: runs the command, records PASS or FAIL, never exits.
assert() {
  local desc="$1"; shift
  if "$@" >/dev/null 2>&1; then PASS=$((PASS + 1)); echo "PASS  $desc"; else FAIL=$((FAIL + 1)); echo "FAIL  $desc"; fi
}
