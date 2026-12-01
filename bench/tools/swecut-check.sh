#!/bin/bash
# Builds each history-cut SWE item image (data/swe-pro-v2/items-cut) and records the checks the owner asked for:
# one commit reachable from any ref, the base commit's parent unreadable, no old object found by fsck; then runs the
# item's own verifier once on the oracle (gate.py run <name> oracle) to show grading still works.
# Usage: swecut-check.sh <out.md> [cut items directory] (run from the bench checkout); BENCH_HOME locates the default items.
set -u
out=$1
cut=${2:-${BENCH_HOME:-$HOME/.pivot-dev/bench}/data/swe-pro-v2/items-cut}
build_log=$(mktemp) || exit
trap 'rm -f -- "$build_log"' EXIT
echo "# SWE history-cut checks ($(date '+%F %T %z'))" > "$out"
python3 -c 'import json,sys; [print(i["name"], i["src"], sep="\t") for i in json.load(open(sys.argv[1]))]' "$cut/items.json" | while IFS=$'\t' read -r name src; do
  df=$src/environment/Dockerfile
  from=$(sed -n 's/^FROM --platform=linux\/amd64 //p' "$df" | head -1)
  base=$(grep -o 'git cat-file -e [0-9a-f]\{40\}' "$df" | awk '{print $4}')
  tag=swecut-$name
  echo "## $name" >> "$out"
  echo "- base commit $base, image FROM $from" >> "$out"
  parent=$(docker run --rm --platform linux/amd64 --entrypoint sh "$from" -c "cd /app && git rev-parse $base^ 2>&1")
  echo "- base's parent in the original image: $parent" >> "$out"
  if ! docker build -q --platform linux/amd64 -t "$tag" "$src/environment" > "$build_log" 2>&1; then
    echo "- BUILD FAILED: $(tail -5 "$build_log" | tr '\n' ' ')" >> "$out"; continue
  fi
  docker run --rm --platform linux/amd64 --entrypoint sh "$tag" -c "cd /app
    echo \"- git log --all --oneline | wc -l: \$(git log --all --oneline | wc -l)\"
    echo \"- git rev-list --all | wc -l: \$(git rev-list --all | wc -l)\"
    echo \"- refs: \$(git for-each-ref --format='%(refname)' | tr '\n' ' ')\"
    echo \"- git cat-file -t $parent (base's parent): \$(git cat-file -t $parent 2>&1 | head -1) (exit \$(git cat-file -t $parent >/dev/null 2>&1; echo \$?))\"
    echo \"- git cat-file -t $base (base): \$(git cat-file -t $base 2>&1 | head -1) (exit \$(git cat-file -t $base >/dev/null 2>&1; echo \$?))\"
    f=\$(git fsck --lost-found 2>&1); echo \"- git fsck --lost-found: \$(printf '%s' \"\$f\" | grep -c .) line(s)\$( [ -n \"\$f\" ] && printf ': %s' \"\$(printf '%s' \"\$f\" | head -5 | tr '\n' ' ')\")\"
    echo \"- .git/lost-found entries: \$(ls .git/lost-found/commit .git/lost-found/other 2>/dev/null | grep -vc ':\$')\"
    echo \"- reflog lines: \$(git reflog --all 2>/dev/null | wc -l), packed-refs: \$(cat .git/packed-refs 2>/dev/null | grep -vc '^#')\"
    echo \"- objects: \$(git count-objects -v | tr '\n' ' ')\"" >> "$out" 2>&1
  python3 bench/gate/gate.py build "cut-$name" harbor "$src" /app > /dev/null
  r=$(python3 bench/gate/gate.py run "cut-$name" oracle)
  echo "- verifier on the oracle (gate.py run cut-$name oracle): reward $(printf '%s' "$r" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["reward"], "errors", d["verifier_errors"], "rc", d["rc"], "seconds", d["seconds"], "job", d["job"])')" >> "$out"
done
echo "done $(date '+%F %T %z')" >> "$out"
