#!/usr/bin/env bash
# Deploy a release tag to the prod instance (the default ~/.pivot, run by the ai.pivot.bot LaunchAgent).
# Run it from the prod checkout, never from a dev worktree:   scripts/deploy.sh <tag>
# Steps: checkout tag, npm ci, back up the settings file and migrate its keys, check, check-config, back up
# pivot.sqlite, restart, confirm the host opened.
# Any failure rolls back to the previous commit, restores the settings file and, if the service was restarted, the
# database backup.
set -euo pipefail

tag="${1:-}"
[[ -n "$tag" ]] || { echo "usage: scripts/deploy.sh <tag>" >&2; exit 2; }
[[ -z "${PIVOT_HOME:-}" ]] || { echo "refusing: PIVOT_HOME is set; deploy only targets the default instance" >&2; exit 2; }

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo"
label="ai.pivot.bot"
domain="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
bot="$HOME/.pivot/bot"
db="$bot/state/pivot.sqlite"
config="$bot/config.json"
log="$bot/state/logs/pivot.out.log"
backup="$HOME/.pivot/bot/state/backups/$(date +%Y%m%d-%H%M%S)"
# The supervisor applies changes to this checkout as they land; while this file exists it only notes them, so the switch
# below (checkout, npm ci) is never applied half done. The restart at the end runs the new tag as a whole.
pause="$bot/state/supervisor.paused"

[[ -z "$(git status --porcelain)" ]] || { echo "refusing: the prod checkout has local changes" >&2; exit 1; }
[[ -f "$plist" ]] || { echo "refusing: $plist is missing; run 'npm run launchd -w @pivot/host -- install --yes' first" >&2; exit 1; }

previous="$(git rev-parse HEAD)"
restarted=0

rollback() {
  echo "deploy failed; rolling back to ${previous:0:12}" >&2
  git checkout --quiet "$previous"
  npm ci --silent
  # The settings file is the operator's own: the previous release reads the keys it had before the migration.
  if [[ -f "$backup/config.json" ]]; then cp -p "$backup/config.json" "$config"; fi
  if [[ $restarted == 1 ]]; then
    launchctl bootout "$domain/$label" 2>/dev/null || true
    if [[ -f "$backup/pivot.sqlite" ]]; then
      rm -f "$db" "$db-wal" "$db-shm"
      cp -p "$backup/pivot.sqlite" "$db"
    fi
    launchctl bootstrap "$domain" "$plist"
  fi
  rm -f "$pause"
  echo "rolled back; the service runs ${previous:0:12}" >&2
}
trap 'rollback' ERR

git fetch --tags --quiet
git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null || { trap - ERR; echo "no tag $tag" >&2; exit 1; }
mkdir -p "$bot/state"
touch "$pause"
git checkout --quiet "tags/$tag"
npm ci --silent
mkdir -p "$backup"
if [[ -f "$config" ]]; then cp -p "$config" "$backup/config.json"; fi
# Settings keys that moved are rewritten before anything reads the file, so new code never meets an old key and the
# service is never left stopped on exit 78. It is idempotent, and --settings-only touches no state, so it is safe with
# the service still up; check-config below reads the rewritten file.
npm run migrate -w @pivot/host -- --settings-only
npm run check
npm run check-config -w @pivot/host

if [[ -f "$db" ]]; then sqlite3 "$db" ".backup '$backup/pivot.sqlite'"; fi
echo "database backup: $backup"

start_lines="$(wc -l < "$log" 2>/dev/null || echo 0)"
restarted=1
launchctl kickstart -k "$domain/$label"

open_timeout="${PIVOT_DEPLOY_OPEN_TIMEOUT:-60}"
for _ in $(seq 1 "$open_timeout"); do
  if tail -n +"$((start_lines + 1))" "$log" 2>/dev/null | grep -q "pivot: open (attempt"; then
    trap - ERR
    rm -f "$pause"
    npm run status -w @pivot/host
    console_plist="$HOME/Library/LaunchAgents/ai.pivot.console.plist"
    if [[ -f "$console_plist" ]]; then
      # The console is not Pivot: a restart failure here is reported but never rolls back the deploy that just succeeded.
      if launchctl kickstart -k "$domain/ai.pivot.console"; then
        echo "restarted ai.pivot.console"
      else
        echo "warning: failed to restart ai.pivot.console (the console, not Pivot itself)" >&2
      fi
    fi
    echo "deployed $tag ($(git rev-parse --short HEAD)); previous ${previous:0:12}; backup $backup"
    exit 0
  fi
  sleep 1
done
echo "the host did not log 'pivot: open' within ${open_timeout} s" >&2
false
