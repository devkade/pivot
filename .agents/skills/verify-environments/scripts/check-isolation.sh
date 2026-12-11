#!/usr/bin/env bash
# Drive PIVOT_HOME against the running sandbox host (launch.sh first). Writes evidence/isolation.txt; exit 1 on any FAIL.
source "$(dirname "$0")/env.sh"
RUN="$(resolve_run)"
# Every command below reads the sandbox Pi that launch.sh wrote, never the person's ~/.pi/agent.
export PI_CODING_AGENT_DIR="$RUN/pi"
EV="$RUN/evidence"
pid="$(run_pid "$RUN")"
[[ -n "$pid" ]] || { echo "no live sandbox host for $RUN; run launch.sh" >&2; exit 1; }
cd "$REPO"

out() { # out <name> <env-and-command...>: run, keep stdout+stderr in evidence, print nothing
  local name="$1"; shift
  set +e; env "$@" > "$EV/$name.txt" 2>&1; echo "exit=$?" >> "$EV/$name.txt"; set -e
}
has() { grep -q -- "$2" "$EV/$1.txt"; }

{
  echo "# isolation run $RUN at head $(git rev-parse --short HEAD)"

  # 1. The host process carries PIVOT_HOME, and HOME was not rewritten.
  host_env="$(ps eww -p "$pid" -o command=)"
  printf '%s\n' "$host_env" | grep -oF "PIVOT_HOME=$RUN/pivot" > "$EV/host-env.txt" || true
  printf '%s\n' "$host_env" | grep -oF " HOME=$REAL_HOME " >> "$EV/host-env.txt" || true
  assert "host runs with the sandbox PIVOT_HOME" grep -qF "PIVOT_HOME=$RUN/pivot" "$EV/host-env.txt"
  assert "HOME is unchanged" grep -qF " HOME=$REAL_HOME " "$EV/host-env.txt"

  # 2. State landed under the sandbox.
  assert "pivot.sqlite is under <PIVOT_HOME>/bot/state" test -f "$RUN/pivot/bot/state/pivot.sqlite"
  assert "telemetry.sqlite is under <PIVOT_HOME>/bot/state" test -f "$RUN/pivot/bot/state/telemetry.sqlite"
  assert "pivot.pid is under <PIVOT_HOME>/bot/state" test -f "$RUN/pivot/bot/state/pivot.pid"

  # 3. Prod gained and lost no names, and gained no verification directory.
  { echo "## $PROD_BOT"; ls -1 "$PROD_BOT" 2>/dev/null || true; echo "## $PROD_AGENT"; ls -1 "$PROD_AGENT" 2>/dev/null || true; } > "$EV/prod-after.txt"
  assert "prod's ~/.pivot/bot and ~/.pivot/agent list the same names as before" diff -q "$EV/prod-before.txt" "$EV/prod-after.txt"
  ls -1 "$PROD_ROOT" 2>/dev/null > "$EV/prod-root-after.txt" || true
  assert "prod's ~/.pivot root lists the same names as before (no verify/ or verify-env/)" diff -q "$EV/prod-root-before.txt" "$EV/prod-root-after.txt"
  assert "the run root is outside prod's home ($ENVCHK_ROOT)" bash -c '[[ "$1" != "$2" && "$1" != "$2"/* ]]' _ "$ENVCHK_ROOT" "$PROD_ROOT"

  # 4. A home of the old layout stops with exit 78 and the migration command, before opening storage.
  old="$RUN/old-layout"
  mkdir -p "$old/bot"
  cp "$RUN/pivot/bot/config.json" "$old/bot/config.json"
  : > "$old/bot/pivot.sqlite"
  out old-layout PIVOT_HOME="$old" node packages/host/src/main.ts
  assert "an old-layout home exits 78 naming the migration command" bash -c "grep -q 'pnpm --filter @pivot/host run migrate' '$EV/old-layout.txt' && grep -q '^exit=78' '$EV/old-layout.txt'"

  # 5. Offline check reads the sandbox's files.
  out check-config PIVOT_HOME="$RUN/pivot" pnpm --filter @pivot/host run check-config
  assert "check-config passes and names <PIVOT_HOME>/bot/config.json" has check-config "$RUN/pivot/bot/config.json: valid"
  assert "check-config reads the sandbox Pi's registry" has check-config "pi: model registry loaded"
  assert "check-config exit 0" has check-config "exit=0"

  # 5. Status reads the sandbox database, not prod's.
  out status PIVOT_HOME="$RUN/pivot" pnpm --filter @pivot/host run status
  assert "status snapshots <PIVOT_HOME>/bot/state/pivot.sqlite" has status "snapshot of $RUN/pivot/bot/state/pivot.sqlite"

  # 6. PIVOT_CONFIG replaces only the settings path; the models still resolve against the sandbox Pi.
  sed 's/envchk-sandbox/envchk-config-only/' "$RUN/pivot/bot/config.json" > "$RUN/other-config.json"
  out config-override PIVOT_HOME="$RUN/pivot" PIVOT_CONFIG="$RUN/other-config.json" pnpm --filter @pivot/host run check-config
  assert "PIVOT_CONFIG moves the settings file" has config-override "$RUN/other-config.json: valid"
  assert "the models still resolve with PIVOT_CONFIG set" has config-override "models: main and executor resolve"

  # 7. A relative PIVOT_HOME stops startup; launchd refuses a non-default instance.
  out relative-home PIVOT_HOME=relative/dir node packages/host/src/main.ts
  assert "a relative PIVOT_HOME stops startup naming 'absolute'" has relative-home "absolute"
  assert "a relative PIVOT_HOME exits non-zero" bash -c "! grep -q '^exit=0' '$EV/relative-home.txt'"
  out launchd-guard PIVOT_HOME="$RUN/pivot" node packages/host/src/launchd-cli.ts print
  assert "launchd-cli refuses when PIVOT_HOME is set (exit 2)" has launchd-guard "exit=2"
  assert "the refusal names PIVOT_HOME" has launchd-guard "PIVOT_HOME"
  assert "launchd-cli wrote no plist" bash -c "! grep -q '<plist' '$EV/launchd-guard.txt'"

  echo "RESULT  $PASS passed, $FAIL failed"
} > "$EV/isolation.txt"
cat "$EV/isolation.txt"
[[ $FAIL -eq 0 ]]
