#!/bin/bash
# Builds pivot-bench-appworld:<appworld commit>-<hash of this folder>, the image every AppWorld item starts from, and
# prints the tag. The InterventionBench adapter writes that tag into each item's Dockerfile.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
commit=$(sed -n 's/^ARG APPWORLD_COMMIT=//p' "$here/Dockerfile")
hash=$(cat "$here/Dockerfile" "$here/requirements.lock" "$here/aw" "$here/aw_daemon.py" "$here/aw_replay.py" | shasum | cut -c1-8)
tag="pivot-bench-appworld:${commit:0:7}-$hash"
docker build -q -t "$tag" "$here" >&2
echo "$tag"
