#!/usr/bin/env bash
# Downloads the public datasets the adapters read. Pinned to the default branch; licences:
# CLINC150 cc-by-3.0 (the repo itself declares none, the HF card says cc-by-3.0), MultiWOZ 2.2 MIT.
set -euo pipefail
out="${1:-${TMPDIR:-/tmp}/pivot-external-routing}"
mkdir -p "$out"
curl -sfL -o "$out/clinc.json" https://raw.githubusercontent.com/clinc/oos-eval/master/data/data_full.json
for s in dev test; do
  curl -sfL -o "$out/mw-$s-001.json" "https://raw.githubusercontent.com/budzianowski/multiwoz/master/data/MultiWOZ_2.2/$s/dialogues_001.json"
done
echo "$out"
