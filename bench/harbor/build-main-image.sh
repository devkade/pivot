#!/bin/bash
# Builds pivot-bench-main:<tag> from this checkout, tracked and untracked files alike (the bench is often uncommitted),
# without the research notes. Prints the tag; the tag names the commit and, when the tree is dirty, a hash of the diff.
set -euo pipefail
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$repo"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

list=$(mktemp)
git ls-files -co --exclude-standard | grep -v -E '^(\.re0|doc|\.scratch|verification)/' > "$list"
rsync -a --files-from="$list" ./ "$stage"/
rm -f "$list"

mkdir -p "$stage/bench/harbor/.stage"
python3 - "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/models.json" "$stage/bench/harbor/.stage/pi-models.json" <<'PY'
import json, sys
src = json.load(open(sys.argv[1]))
providers = src.get("providers", src)
keep = {"opencodex": providers["opencodex"]}
json.dump({"providers": keep} if "providers" in src else keep, open(sys.argv[2], "w"), indent=1)
PY

commit=$(git rev-parse --short HEAD)
dirty=$( { git diff HEAD; git ls-files -o --exclude-standard | sort | xargs cat 2>/dev/null || true; } | shasum | cut -c1-8)
tag="$commit-$dirty"
docker build -q -f bench/harbor/main.Dockerfile -t "pivot-bench-main:$tag" -t pivot-bench-main:latest "$stage" >&2
echo "pivot-bench-main:$tag"
