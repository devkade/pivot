#!/usr/bin/env bash
# Drive scripts/deploy.sh against a throwaway fixture, never the real prod:
#   a temp HOME, a local bare git remote with tags, a tiny project, and a fake `launchctl` on PATH.
# usage: deploy-sandbox.sh [all|success|check-fails|host-fails|refusals|console|settings]
# Evidence goes to <run>/evidence/deploy-<scenario>.txt; the fixture is deleted on exit.
source "$(dirname "$0")/env.sh"
want="${1:-all}"
case "$want" in all|success|check-fails|host-fails|refusals|console|settings) ;; *) echo "usage: deploy-sandbox.sh [all|success|check-fails|host-fails|refusals|console|settings]" >&2; exit 2;; esac
command -v sqlite3 >/dev/null || { echo "sqlite3 is required" >&2; exit 1; }

RUN="${PIVOT_ENVCHK_RUN:-$ENVCHK_ROOT/deploy-$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$RUN/evidence"
S="$(mktemp -d "${TMPDIR:-/tmp}/envchk-deploy.XXXXXX")"
trap 'rm -rf "$S"' EXIT
export FAKE_LAUNCHCTL_LOG="$S/launchctl.log"
export PIVOT_DEPLOY_OPEN_TIMEOUT=4
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=advice.detachedHead GIT_CONFIG_VALUE_0=false

# ---- fixture -------------------------------------------------------------------------------------------------
build_fixture() {
  rm -rf "$S/home" "$S/remote.git" "$S/seed" "$S/prod" "$S/bin"; : > "$FAKE_LAUNCHCTL_LOG"
  mkdir -p "$S/home/Library/LaunchAgents" "$S/home/.pivot/bot" "$S/bin" "$S/seed/scripts" "$S/seed/packages/host"
  : > "$S/home/Library/LaunchAgents/ai.pivot.bot.plist"

  # The real deploy script under test.
  cp "$REPO/scripts/deploy.sh" "$S/seed/scripts/deploy.sh"
  cat > "$S/seed/package.json" <<'JSON'
{"name":"fx","private":true,"workspaces":["packages/*"],"scripts":{"check":"node check.js"}}
JSON
  echo 'if (require("fs").existsSync("BAD")) { console.error("check failed: BAD present"); process.exit(1); }' > "$S/seed/check.js"
  # migrate is the repository's real migrate CLI against the fixture home: the key rewrite a deploy depends on is the
  # one the host ships, not a stand-in. check-config and status stay trivial, as the skill's gotchas say.
  cat > "$S/seed/packages/host/package.json" <<JSON
{"name":"@pivot/host","version":"0.0.0","private":true,"scripts":{"check-config":"node -e \\"process.exit(0)\\"","status":"node -e \\"console.log('status ok')\\"","migrate":"PIVOT_HOME=\$HOME/.pivot node $REPO/packages/host/src/migrate-cli.ts"}}
JSON
  echo node_modules > "$S/seed/.gitignore"
  ( cd "$S/seed" && git init -q && HOME="$S/home" npm install --package-lock-only --silent >/dev/null 2>&1 \
    && git add -A && git -c user.email=t@t -c user.name=t commit -qm v1 && git tag v1 \
    && echo 2 > VERSION && git add -A && git -c user.email=t@t -c user.name=t commit -qm v2 && git tag v2 \
    && git checkout -q v1 && touch BAD && git add -A && git -c user.email=t@t -c user.name=t commit -qm bad-check && git tag vbad-check \
    && git checkout -q v1 && touch OPEN_FAILS && git add -A && git -c user.email=t@t -c user.name=t commit -qm open-fails && git tag vopen-fails )
  git clone -q --bare "$S/seed" "$S/remote.git"
  git clone -q "$S/remote.git" "$S/prod" && git -C "$S/prod" checkout -q v1
  chmod +x "$S/prod/scripts/deploy.sh"

  # The database prod "has" before a deploy, in bot/state.
  mkdir -p "$S/home/.pivot/bot/state"
  sqlite3 "$S/home/.pivot/bot/state/pivot.sqlite" "create table t(v text); insert into t values('before');"

  # A launchctl that records calls and plays the service: opens, or (code tagged OPEN_FAILS) writes to the DB and never
  # opens. Only a kickstart of ai.pivot.bot drives the Pivot log and database; a kickstart of ai.pivot.console (the
  # deploy.sh console restart) is just recorded, and fails when FAKE_CONSOLE_KICKSTART_FAIL is set.
  cat > "$S/bin/launchctl" <<'SH'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LAUNCHCTL_LOG"
if [[ "$1" == "kickstart" && "$*" == *ai.pivot.console ]]; then
  [[ -z "${FAKE_CONSOLE_KICKSTART_FAIL:-}" ]] || exit 1
  exit 0
fi
if [[ "$1" == "kickstart" ]]; then
  # Whether deploy.sh still held the supervisor's pause marker when it restarted the service.
  [[ -f "$HOME/.pivot/bot/state/supervisor.paused" ]] && echo "pause-marker present at kickstart" >> "$FAKE_LAUNCHCTL_LOG"
  log="$HOME/.pivot/bot/state/logs/pivot.out.log"; mkdir -p "$(dirname "$log")"
  if [[ -f "$FAKE_PROD_REPO/OPEN_FAILS" ]]; then
    sqlite3 "$HOME/.pivot/bot/state/pivot.sqlite" "insert into t values('poison')"; echo "pivot: session failed" >> "$log"
  else
    sqlite3 "$HOME/.pivot/bot/state/pivot.sqlite" "insert into t values('new-service-write')"; echo "pivot: open (attempt 1)" >> "$log"
  fi
fi
SH
  chmod +x "$S/bin/launchctl"
}

deploy() { # deploy <tag> [extra env...]; output in $S/out.txt, exit code in $RC
  set +e
  ( cd "$S/prod" && env HOME="$S/home" PATH="$S/bin:$PATH" FAKE_PROD_REPO="$S/prod" "${@:2}" ./scripts/deploy.sh "$1" ) > "$S/out.txt" 2>&1
  RC=$?; set -e
}
head_tag() { git -C "$S/prod" describe --tags --exact-match HEAD 2>/dev/null || git -C "$S/prod" rev-parse --short HEAD; }
db_has() { [[ "$(sqlite3 "$S/home/.pivot/bot/state/pivot.sqlite" "select count(*) from t where v='$1'" 2>/dev/null || echo 0)" == "1" ]]; }
ctl_has() { grep -q "^$1" "$FAKE_LAUNCHCTL_LOG"; }
no_pause() { [[ ! -e "$S/home/.pivot/bot/state/supervisor.paused" ]]; }
backup_db() { ls "$S/home/.pivot/bot/state/backups/"*/pivot.sqlite 2>/dev/null | head -1; }
backup_has() { [[ "$(sqlite3 "$(backup_db)" "select count(*) from t where v='$1'" 2>/dev/null || echo 0)" == "1" ]]; }

finish() { # finish <scenario>: evidence file, then reset counters for the next one
  {
    echo "# deploy-sandbox $1 at head $(git -C "$REPO" rev-parse --short HEAD)"
    echo "## deploy.sh output (exit $RC)"; cat "$S/out.txt"
    echo "## fake launchctl calls"; cat "$FAKE_LAUNCHCTL_LOG"
    echo "## prod checkout now at: $(head_tag)"
    echo "## database rows"; sqlite3 "$S/home/.pivot/bot/state/pivot.sqlite" "select v from t" 2>&1 || echo "(database unreadable)"
    echo "## backups"; ls -R "$S/home/.pivot/bot/state/backups" 2>/dev/null || echo none
  } > "$RUN/evidence/deploy-$1.txt"
}

scenario_success() {
  echo "== success: deploy v2 over v1"; build_fixture; deploy v2; finish success
  assert "exit 0" test "$RC" -eq 0
  assert "prod checkout is at v2" test "$(head_tag)" = v2
  assert "the service was restarted (kickstart)" ctl_has "kickstart -k"
  assert "a database backup was taken before the restart" test -n "$(backup_db)"
  assert "the backup holds the pre-deploy row and not the new service's" bash -c "$(declare -f backup_has backup_db); S='$S'; backup_has before && ! backup_has new-service-write"
  assert "the live database kept the pre-deploy row" db_has before
  assert "the restarted service's own write is in the live database" db_has new-service-write
  assert "status ran at the end" grep -q "status ok" "$S/out.txt"
  assert "the supervisor was paused while the checkout switched (marker present at the restart)" ctl_has "pause-marker present at kickstart"
  assert "the pause marker is gone after the deploy" no_pause
}
scenario_check_fails() {
  echo "== check-fails: deploy a tag whose npm run check fails"; build_fixture; deploy vbad-check; finish check-fails
  assert "exit non-zero" test "$RC" -ne 0
  assert "prod checkout is back at v1" test "$(head_tag)" = v1
  assert "the service was never restarted" bash -c "! grep -q . '$FAKE_LAUNCHCTL_LOG'"
  assert "no database backup was taken" test -z "$(backup_db)"
  assert "the only backup is the settings file, taken before the migration" bash -c "[[ -z \"\$(ls \"$S/home/.pivot/bot/state/backups/\"*/pivot.sqlite 2>/dev/null)\" ]]"
  assert "the database is untouched" db_has before
  assert "the output says it rolled back" grep -q "rolling back" "$S/out.txt"
  assert "the pause marker is gone after the rollback" no_pause
}
scenario_host_fails() {
  echo "== host-fails: deploy a tag whose host never logs 'pivot: open'"; build_fixture; deploy vopen-fails; finish host-fails
  assert "exit non-zero" test "$RC" -ne 0
  assert "prod checkout is back at v1" test "$(head_tag)" = v1
  assert "the service was restarted, stopped and started again" bash -c "grep -q '^kickstart' '$FAKE_LAUNCHCTL_LOG' && grep -q '^bootout' '$FAKE_LAUNCHCTL_LOG' && grep -q '^bootstrap' '$FAKE_LAUNCHCTL_LOG'"
  assert "in that order: kickstart, then bootout, then bootstrap" bash -c "awk '/^kickstart/{k=NR} /^bootout/{b=NR} /^bootstrap/{s=NR} END{exit !(k && b && s && k < b && b < s)}' '$FAKE_LAUNCHCTL_LOG'"
  assert "the failed release's database write is gone" bash -c "$(declare -f db_has); S='$S'; ! db_has poison"
  assert "the pre-deploy row is back" db_has before
  assert "the backup survives for inspection" test -n "$(backup_db)"
  assert "the pause marker is gone after the rollback" no_pause
}
scenario_refusals() {
  echo "== refusals: dirty tree, PIVOT_HOME, missing tag, missing plist"; build_fixture
  echo dirty > "$S/prod/dirty.txt"; deploy v2; local rc_dirty=$RC; rm "$S/prod/dirty.txt"
  deploy v2 PIVOT_HOME=/tmp/x; local rc_home=$RC
  deploy no-such-tag; local rc_tag=$RC; local out_tag; out_tag="$(cat "$S/out.txt")"
  rm "$S/home/Library/LaunchAgents/ai.pivot.bot.plist"; deploy v2; local rc_plist=$RC
  deploy ""; local rc_usage=$RC
  RC="dirty=$rc_dirty home=$rc_home tag=$rc_tag plist=$rc_plist usage=$rc_usage"; finish refusals
  assert "a dirty prod checkout is refused (exit 1)" test "$rc_dirty" -eq 1
  assert "a set PIVOT_HOME is refused (exit 2)" test "$rc_home" -eq 2
  assert "an unknown tag is refused (exit 1) and says so" bash -c "[[ $rc_tag -eq 1 ]] && grep -q 'no tag' <<< '$out_tag'"
  assert "a missing LaunchAgent plist is refused (exit 1)" test "$rc_plist" -eq 1
  assert "a missing tag argument is refused (exit 2)" test "$rc_usage" -eq 2
  assert "the usage line is printed" grep -q "usage: scripts/deploy.sh" "$S/out.txt"
  assert "none of them touched the service or the checkout" bash -c "! grep -q . '$FAKE_LAUNCHCTL_LOG'" && assert "the checkout is still v1" test "$(head_tag)" = v1
}

scenario_console() {
  echo "== console: a present ai.pivot.console.plist is kickstarted after a successful deploy, an absent one changes nothing, and a failed console restart does not roll back Pivot"
  build_fixture; deploy v2; local rc_absent=$RC
  local calls_absent; calls_absent="$(cat "$FAKE_LAUNCHCTL_LOG")"
  local out_absent; out_absent="$(cat "$S/out.txt")"

  : > "$S/home/Library/LaunchAgents/ai.pivot.console.plist"
  deploy v2; local rc_present=$RC
  local calls_present; calls_present="$(cat "$FAKE_LAUNCHCTL_LOG")"
  local out_present; out_present="$(cat "$S/out.txt")"

  deploy v2 FAKE_CONSOLE_KICKSTART_FAIL=1; local rc_fail=$RC
  local out_fail; out_fail="$(cat "$S/out.txt")"

  RC="absent=$rc_absent present=$rc_present restart-fails=$rc_fail"; finish console
  assert "a missing console plist: deploy exits 0" test "$rc_absent" -eq 0
  assert "a missing console plist: no ai.pivot.console call at all" bash -c "! grep -q ai.pivot.console <<< '$calls_absent'"
  assert "a present console plist: deploy still exits 0" test "$rc_present" -eq 0
  assert "a present console plist: kickstart -k gui/\$(id -u)/ai.pivot.console was called" grep -q "kickstart -k gui/$(id -u)/ai.pivot.console" <<< "$calls_present"
  assert "a present console plist: the output says it restarted the console" grep -q "restarted ai.pivot.console" <<< "$out_present"
  assert "a failed console restart: deploy still exits 0, Pivot's own deploy is not rolled back" test "$rc_fail" -eq 0
  assert "a failed console restart: the warning is reported" grep -q "failed to restart ai.pivot.console" <<< "$out_fail"
}

# A settings file as the release before the rename left it, and what the key is now.
write_old_config() { printf '{\n  "version": 1,\n  "instance": "fx",\n  "extensions": {\n    "chat": {\n      "package": "@pivot/extension-messenger",\n      "settings": {}\n    }\n  }\n}\n' > "$S/home/.pivot/bot/config.json"; }
config_key() { node -e 'const c=require(process.argv[1]);console.log(c.extensions?"extensions":c.extensions?"extensions":"neither")' "$S/home/.pivot/bot/config.json"; }
backup_config() { ls "$S/home/.pivot/bot/state/backups/"*/config.json 2>/dev/null | head -1; }

scenario_settings() {
  echo "== settings: an old config.json is migrated by the deploy, and a rollback puts the old one back"
  build_fixture; write_old_config; deploy v2; finish settings-migrated
  assert "exit 0" test "$RC" -eq 0
  assert "the deployed settings file uses the new key" test "$(config_key)" = extensions
  assert "the migration ran before check-config" grep -q 'renamed "extensions" to "extensions"' "$S/out.txt"
  assert "the settings file was backed up before the migration, with the old key" bash -c "$(declare -f backup_config); S='$S'; grep -q '\"extensions\"' \"\$(backup_config)\""
  assert "the service was restarted on the migrated file" ctl_has "kickstart -k"

  echo "== settings: the same deploy, but the gate fails after the migration"
  build_fixture; write_old_config; deploy vbad-check; finish settings-rollback
  assert "exit non-zero" test "$RC" -ne 0
  assert "prod checkout is back at v1" test "$(head_tag)" = v1
  assert "the operator's settings file is back on the old key, which the rolled-back release reads" test "$(config_key)" = extensions
  assert "the service was never restarted" bash -c "! grep -q . '$FAKE_LAUNCHCTL_LOG'"
}

run_one() { "scenario_$1"; }
{
  case "$want" in
    all) run_one success; run_one check_fails; run_one host_fails; run_one refusals; run_one console; run_one settings;;
    check-fails) run_one check_fails;; host-fails) run_one host_fails;; *) run_one "$want";;
  esac
  echo "RESULT  $PASS passed, $FAIL failed"
} > "$RUN/evidence/deploy-summary.txt"
cat "$RUN/evidence/deploy-summary.txt"
echo "evidence: $RUN/evidence"
[[ $FAIL -eq 0 ]]
