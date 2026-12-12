#!/usr/bin/env bash
# Internal activation boundary. Use pivot install, update or rollback, not this script directly.
set -euo pipefail
umask 077

mode="${1:-}"
root="${2:-}"
tag="${3:-}"
expected_oid="${4:-}"
expected_commit="${5:-}"
fail() { printf 'deploy: %s\n' "$*" >&2; exit 1; }
[[ $# == 5 && ( "$mode" == install || "$mode" == update ) && "$root" == /* && "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ && "$expected_oid" =~ ^[0-9a-f]{40}$ && "$expected_commit" =~ ^[0-9a-f]{40}$ ]] || fail 'invalid activation arguments'
[[ -z "${PIVOT_HOME:-}${PIVOT_CONFIG:-}" ]] || fail 'unset PIVOT_HOME and PIVOT_CONFIG'
label="${PIVOT_LAUNCH_AGENT_LABEL:?}"
[[ "$label" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]] || fail 'invalid LaunchAgent label'
node="${PIVOT_DEPLOY_NODE:?}"
domain="gui/$(id -u)"
target="$domain/$label"
plist="$HOME/Library/LaunchAgents/$label.plist"
bot="$HOME/.pivot/bot"
state="$bot/state"
config="$bot/config.json"
db="$state/pivot.sqlite"
# Chord migrates this file in place when a newer release opens it, and an older release then refuses to open it.
telemetry="$state/telemetry.sqlite"
log="$state/logs/pivot.out.log"
current="$root/current"
retained="$root/previous"
release="$root/releases/$tag"
entry="packages/host/src/supervisor-cli.ts"

[[ -d "$root/.install-lock" && ! -L "$release" ]] || fail 'release is not staged in an installation transaction'
cd "$release"
"$node" --input-type=module -e '
  import { readFileSync } from "node:fs";
  const { format, tag, oid, commit } = JSON.parse(readFileSync("pivot-release.json", "utf8"));
  if (format !== 1 || [tag, oid, commit].some((value, i) => value !== process.argv[i + 1])) process.exit(1);
' "$tag" "$expected_oid" "$expected_commit" || fail 'staged release no longer matches the selected tag object and commit'
[[ -f "$config" && ! -L "$config" ]] || fail 'config.json must be a regular file'
open_timeout="${PIVOT_DEPLOY_OPEN_TIMEOUT:-60}"
[[ "$open_timeout" =~ ^[1-9][0-9]*$ ]] || fail 'invalid readiness timeout'

previous=''
if [[ "$mode" == update ]]; then
  previous="$(readlink "$current")"
  [[ "$previous" == releases/* && -d "$current" ]] || fail 'current is not an installed release'
  [[ -f "$plist" && ! -L "$plist" ]] || fail 'LaunchAgent plist is missing or not a regular file'
  loaded="$(launchctl print "$target")" || fail 'LaunchAgent is not loaded'
  [[ "$(plutil -extract WorkingDirectory raw -o - "$plist")" == "$current" && \
     "$(plutil -extract ProgramArguments.1 raw -o - "$plist")" == "$current/$entry" ]] || fail 'LaunchAgent plist does not point at the active installation'
  grep -Fqx "working directory = $current" <<< "$(printf '%s\n' "$loaded" | sed 's/^[[:space:]]*//')" || fail 'loaded LaunchAgent does not point at the active installation'
else
  [[ ! -e "$current" && ! -L "$current" && ! -e "$plist" && ! -L "$plist" ]] || fail 'installation or LaunchAgent already exists'
  # Distinguish an absent service from a missing command.
  command -v launchctl >/dev/null || fail 'launchctl is required'
  if launchctl print "$target" >/dev/null 2>&1; then fail 'LaunchAgent already exists'; fi
fi

mkdir -p "$state/backups" "$(dirname "$plist")"
backup="$(mktemp -d "$state/backups/deploy.XXXXXXXX")"
echo "backup: $backup"
cp -p "$config" "$backup/config.json"
stopped=0
migrating=0
switched=0
starting=0
committed=0

switch_link() {
  "$node" --input-type=module -e '
    import { renameSync, symlinkSync } from "node:fs";
    const [link, path, temporary] = process.argv.slice(1);
    symlinkSync(link, temporary);
    renameSync(temporary, path);
  ' "$1" "$2" "$root/.install-lock/$3"
}

stop_candidate() {
  # Never restore the database under a job that might still hold it.
  if launchctl print "$target" >/dev/null 2>&1; then launchctl bootout "$target" || return; fi
  if launchctl print "$target" >/dev/null 2>&1; then return 1; fi
}

rollback() {
  local rc=$?
  trap - EXIT
  [[ $committed == 0 ]] || return "$rc"
  echo 'deploy failed; rolling back' >&2
  if [[ $starting == 1 ]]; then stop_candidate || { echo 'rollback could not stop the LaunchAgent' >&2; return "$rc"; }; fi
  if [[ $switched == 1 ]]; then
    if [[ -n "$previous" ]]; then switch_link "$previous" "$current" restore || return "$rc"; else rm "$current" || return "$rc"; fi
  fi
  if [[ $migrating == 1 ]]; then cp -p "$backup/config.json" "$config" || return "$rc"; fi
  if [[ $starting == 1 ]]; then
    rm -f "$db" "$db-wal" "$db-shm" "$telemetry" "$telemetry-wal" "$telemetry-shm" || return "$rc"
    if [[ -f "$backup/pivot.sqlite" ]]; then cp -p "$backup/pivot.sqlite" "$db" || return "$rc"; fi
    if [[ -f "$backup/telemetry.sqlite" ]]; then cp -p "$backup/telemetry.sqlite" "$telemetry" || return "$rc"; fi
    if [[ "$mode" == install ]]; then rm -f "$plist" || return "$rc"; fi
  fi
  if [[ $stopped == 1 ]]; then launchctl bootstrap "$domain" "$plist" || return "$rc"; fi
  echo 'rollback completed' >&2
  return "$rc"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$mode" == update ]]; then
  launchctl bootout "$target"
  stopped=1
fi
for file in "$db" "$telemetry"; do
  if [[ -f "$file" ]]; then
    "$node" --disable-warning=ExperimentalWarning --input-type=module -e '
      import { backup, DatabaseSync } from "node:sqlite";
      const database = new DatabaseSync(process.argv[1], { readOnly: true });
      try { await backup(database, process.argv[2]); } finally { database.close(); }
    ' "$file" "$backup/$(basename "$file")"
  fi
done
migrating=1
"$node" packages/host/src/cli/migrate-cli.ts --settings-only
"$node" packages/host/src/cli/check-config-cli.ts

start_bytes=0
if [[ -f "$log" ]]; then start_bytes="$(wc -c < "$log")"; fi
switch_link "releases/$tag" "$current" activate
switched=1
starting=1
if [[ "$mode" == install ]]; then
  PIVOT_LAUNCHD_DIR="$current" "$node" packages/host/src/cli/launchd-cli.ts install --yes
else
  launchctl bootstrap "$domain" "$plist"
fi

for (( attempt=0; attempt<open_timeout; attempt++ )); do
  if [[ -f "$log" ]] && grep -q 'pivot: open (attempt' <<< "$(tail -c +"$((start_bytes + 1))" "$log")"; then
    if [[ -n "$previous" ]]; then switch_link "$previous" "$retained" retain; fi
    committed=1
    printf 'active: %s (%s)\n' "$tag" "$expected_commit"
    exit 0
  fi
  sleep 1
done
fail "the host did not log 'pivot: open' within $open_timeout s"
