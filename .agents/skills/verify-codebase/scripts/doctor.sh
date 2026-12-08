#!/usr/bin/env bash
# Read-only: is this checkout worth measuring, and will the timings mean anything? Run it first, and whenever a number
# looks off. Exit 0: measure. Exit 1: fix what it names first.
set -u
root=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "FAIL not inside a git checkout"; exit 1; }
cd "$root"
fail=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }
warn() { echo "warn $*"; }

major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$major" -ge 24 ] && ok "node $(node -v)" || bad "node 24 or later is needed (have $(node -v 2>/dev/null || echo none))"
[ -f package.json ] && grep -q '"name": "pivot"' package.json && ok "Pivot checkout at $root" || bad "$root is not the Pivot repository"

# Workspace links must point into this checkout, or the unit timings measure another tree (a worktree without its own
# install resolves @pivot/* to the main checkout). pnpm links a dependency beside the package that declares it, so the
# links to read are the root's and the workspaces' own.
[ -d node_modules/.pnpm ] && ok "an install is here" || bad "no node_modules here: run pnpm install --frozen-lockfile"
for link in node_modules/@pivot/* packages/*/node_modules/@pivot/* extensions/*/node_modules/@pivot/*; do
  [ -e "$link" ] || [ -L "$link" ] || continue
  pkg=${link#*node_modules/@pivot/}
  # A link to a directory that no longer exists comes from a lock naming a deleted workspace: a fresh install makes it
  # again, and nothing imports it, so it spoils no number.
  if [ -L "$link" ] && [ ! -e "$link" ]; then warn "$link points at a deleted workspace: pnpm-lock.yaml still lists it"; continue; fi
  target=$(cd "$link" && pwd -P)
  case "$target" in "$(pwd -P)"/*) ok "@pivot/$pkg -> this checkout" ;; *) bad "@pivot/$pkg resolves to $target, not this checkout: run pnpm install --frozen-lockfile here" ;; esac
done

dirty=$(git status --porcelain | wc -l | tr -d ' ')
[ "$dirty" -eq 0 ] && ok "clean tree at $(git rev-parse --short HEAD)" || warn "$dirty uncommitted files: the numbers describe the working tree, not $(git rev-parse --short HEAD)"

cores=$(sysctl -n hw.ncpu 2>/dev/null || nproc)
load=$(uptime | sed -E 's/.*load averages?: ([0-9.]+).*/\1/')
others=$(pgrep -fl 'node .*--test|node .*child\.ts' | grep -v "$$" | wc -l | tr -d ' ')
if awk "BEGIN{exit !($load > $cores)}"; then warn "load $load > $cores cores: timings will not compare with other runs"; else ok "load $load on $cores cores"; fi
[ "$others" -eq 0 ] && ok "no other test run on this machine" || warn "$others other node test processes running (pgrep -fl 'node .*--test'): timings will be inflated"
command -v java >/dev/null 2>&1 && java -version >/dev/null 2>&1 && ok "java present (TLA+ branches can run by hand)" || warn "no Java runtime: the TLA+ branches are listed but cannot run here"
exit $fail
