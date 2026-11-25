#!/bin/bash
# Builds the U arm's `main` image and prints its name: Ultimate at one commit of its clone, read from git so nothing
# uncommitted gets in and nothing in the clone changes, plus bench/ultimate/ from this checkout.
#
#   build-image.sh [<ultimate clone>] [<ultimate commit>]     defaults: ~/src/lab/ultimate, its HEAD
#
# Tagged pivot-bench-ultimate:<ultimate commit>-bench-<hash of bench/ultimate>.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
clone=${1:-$HOME/src/lab/ultimate}
commit=$(git -C "$clone" rev-parse --short=8 "${2:-HEAD}^{commit}")
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/ultimate" "$stage/ubench"
git -C "$clone" archive "$commit" | tar -x -C "$stage/ultimate"
cp "$here"/bash-route "$here"/drive.ts "$here"/run-in-main.sh "$here"/user-settings.json "$stage/ubench/"
python3 - "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/models.json" "$stage/ubench/pi-models.json" <<'PY'
import json, sys
src = json.load(open(sys.argv[1]))
providers = src.get("providers", src)
keep = {"opencodex": providers["opencodex"]}
json.dump({"providers": keep} if "providers" in src else keep, open(sys.argv[2], "w"), indent=1)
PY
bench=$(cat "$here"/Dockerfile "$stage"/ubench/* | shasum | cut -c1-8)
tag="pivot-bench-ultimate:$commit-bench-$bench"
docker build -q -f "$here/Dockerfile" -t "$tag" "$stage" >&2
echo "$tag"
