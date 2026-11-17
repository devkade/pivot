#!/bin/bash
# Builds the image a bundle's `main` service starts from, without the research notes, and prints its name.
#
#   build-main-image.sh                              this checkout, tracked and untracked files alike (the bench is often
#                                                    uncommitted); tagged <commit>-<hash of the diff>, and latest
#   build-main-image.sh <pivot tag> <bench commit>   Pivot as released at the tag, with bench/ from the commit, both read
#                                                    from git so nothing uncommitted gets in; tagged
#                                                    <pivot tag>-bench-<commit>, and latest is left alone
#
# The second form is the one a measurement runs on: the numbers belong to the tag, and the bench is the instrument.
set -euo pipefail
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$repo"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
research='^(\.re0|doc|\.scratch|verification)/'

case $# in
  0)
    list=$(mktemp)
    git ls-files -co --exclude-standard | grep -v -E "$research" > "$list"
    rsync -a --files-from="$list" ./ "$stage"/
    rm -f "$list"
    commit=$(git rev-parse --short HEAD)
    dirty=$( { git diff HEAD; git ls-files -o --exclude-standard | sort | xargs cat 2>/dev/null || true; } | shasum | cut -c1-8)
    tags=(-t "pivot-bench-main:$commit-$dirty" -t pivot-bench-main:latest)
    ;;
  2)
    pivot=$1
    git rev-parse -q --verify "refs/tags/$pivot" > /dev/null || { echo "no such tag: $pivot" >&2; exit 2; }
    bench=$(git rev-parse --short "$2^{commit}")
    git archive "$pivot" | tar -x -C "$stage"
    rm -rf "$stage/.re0" "$stage/doc" "$stage/.scratch" "$stage/verification" "$stage/bench"
    git archive "$bench" bench | tar -x -C "$stage"
    tags=(-t "pivot-bench-main:$pivot-bench-$bench")
    ;;
  *)
    echo "usage: build-main-image.sh [<pivot tag> <bench commit>]" >&2
    exit 2
    ;;
esac

mkdir -p "$stage/bench/harbor/.stage"
python3 - "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/models.json" "$stage/bench/harbor/.stage/pi-models.json" <<'PY'
import json, sys
src = json.load(open(sys.argv[1]))
providers = src.get("providers", src)
keep = {"opencodex": providers["opencodex"]}
json.dump({"providers": keep} if "providers" in src else keep, open(sys.argv[2], "w"), indent=1)
PY
docker build -q -f bench/harbor/main.Dockerfile "${tags[@]}" "$stage" >&2
echo "${tags[1]}"
