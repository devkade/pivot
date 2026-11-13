#!/bin/bash
# Gets this checkout ready to run: the runner's offline checks, then the `main` image built from the checkout (tracked
# and untracked files). Prints the exact image tag last. Ready means doctor.sh then shows no FAIL line.
set -euo pipefail
source "$(dirname "$0")/env.sh"
cd "$REPO"
node --test bench/runner/*.test.ts >/dev/null || { echo "launch: runner offline tests fail (node --test bench/runner/*.test.ts)" >&2; exit 1; }
npx tsc -p bench/tsconfig.json || { echo "launch: bench typecheck fails" >&2; exit 1; }
tag=$(bash bench/harbor/build-main-image.sh)
want=$(expected_tag)
[ "$tag" = "$want" ] || { echo "launch: built $tag but the checkout now hashes to $want (a file changed during the build); run again" >&2; exit 1; }
echo "$tag"
