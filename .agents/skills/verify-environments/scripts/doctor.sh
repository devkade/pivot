#!/usr/bin/env bash
# Read-only: is this checkout and run worth driving?
source "$(dirname "$0")/env.sh"
ok() { echo "ok    $*"; }; warn() { echo "warn  $*"; }; bad() { echo "BAD   $*"; rc=1; }
rc=0

node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' && ok "node $(node -v)" || bad "node >= 24 needed"
command -v sqlite3 >/dev/null && ok "sqlite3 present (deploy.sh uses it)" || bad "sqlite3 missing"
[[ -d "$REPO/node_modules/@earendil-works" ]] && ok "node_modules installed in $REPO" || bad "no node_modules; run npm ci"
[[ -x "$REPO/scripts/deploy.sh" ]] && ok "scripts/deploy.sh is executable" || bad "scripts/deploy.sh missing or not executable"
grep -q "pivotPaths" "$REPO/packages/host/src/paths.ts" && ok "paths.ts has PIVOT_HOME support" || bad "paths.ts has no PIVOT_HOME support (wrong branch?)"
[[ -z "${PIVOT_HOME:-}" ]] && ok "PIVOT_HOME is unset in this shell" || bad "PIVOT_HOME=$PIVOT_HOME is set; scripts that must see the default instance will refuse"
echo "info  checkout: $(git -C "$REPO" rev-parse --short HEAD) on $(git -C "$REPO" branch --show-current), $(git -C "$REPO" status --porcelain | wc -l | tr -d ' ') changed files"

plist="$REAL_HOME/Library/LaunchAgents/ai.pivot.bot.plist"
if [[ -f "$plist" ]]; then
  prog="$(grep -A3 ProgramArguments "$plist" | grep -oE '/[^<]*(supervisor-cli|main)\.ts' | head -1)"
  info="prod LaunchAgent runs $prog"
  case "$prog" in "$REPO"/*) warn "$info (this checkout; prod is not separated from it yet)";; *) ok "$info";; esac
else
  warn "no prod LaunchAgent installed"
fi
[[ -d "$REAL_HOME/pivot-prod" ]] && ok "~/pivot-prod exists" || warn "~/pivot-prod does not exist yet (first deploy not done)"

if cur="$(resolve_run 2>/dev/null)"; then
  pid="$(run_pid "$cur")"
  [[ -n "$pid" ]] && ok "sandbox host pid $pid (PIVOT_HOME=$cur/pivot)" || warn "run $cur has no live host"
else
  echo "info  no sandbox run (launch.sh starts one)"
fi

# Runs an older version left in prod's home are only evidence, and this skill never deletes them: list them.
for d in "$PROD_ROOT/verify" "$PROD_ROOT/verify-env"; do
  [[ -d "$d" ]] || continue
  echo "info  old verification runs under prod's home: $d ($(ls -1 "$d" 2>/dev/null | wc -l | tr -d ' ') entries; delete by hand, never by a script)"
done
exit $rc
