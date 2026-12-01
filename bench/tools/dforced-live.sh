#!/bin/bash
# Usage: dforced-live.sh <remote job dir> <remote guard log> <remote stats.tsv> [remote]; BENCH_REMOTE supplies remote, BENCH_HOME supplies the local output directory.
# Snapshot the second bench host: trial status and rewards, guard log tail, VM sample, disk, and provider activity.
set -euo pipefail
job=${1:?remote job directory required}; guard=${2:?remote guard log required}; stats=${3:?remote stats file required}
remote=${4:-${BENCH_REMOTE:?set BENCH_REMOTE or pass a remote target}}
out=${BENCH_HOME:-$HOME/.pivot-dev/bench}/dev-v1-dforced.live-$(date +%H%M).txt
printf -v args '%q ' "$job" "$guard" "$stats"
ssh -- "$remote" "bash -s -- $args" > "$out" <<'REMOTE'
job=$1; guard=$2; stats=$3
for d in "$job"/*/; do
  [ -d "$d" ] || continue
  state=run; [ ! -f "$d/result.json" ] || state=done
  reward=$(cat "$d/verifier/reward.json" 2>/dev/null | tr -d '\n ')
  echo "$(basename "$d") $state $reward"
done
tail -3 "$guard"
awk -F'\t' '$2=="vm"' "$stats" | tail -1
df -Pk "$job" | awk 'NR==2 {print int($4 / 1048576) " GB free"}'
for c in $(docker ps --format '{{.Names}}' | grep env-main); do
  echo "$c $(docker exec -w /opt/pivot "$c" node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("/pivot-home/bot/state/pivot.sqlite",{readOnly:true});const r=JSON.parse(db.prepare("select record from entries order by rowid desc limit 1").get().record);const m=(r.model||[])[0]||{};const n=db.prepare("select count(*) c from entries").get().c;console.log("entries="+n, "last="+Math.round((Date.now()-(m.timestamp||0))/1000)+"s")' 2>&1)"
done
for c in $(docker ps --format '{{.Names}}' | grep env-main); do
  echo "$c provider-errors=$(docker exec -w /opt/pivot "$c" node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("/pivot-home/bot/state/pivot.sqlite",{readOnly:true});let n=0;for(const r of db.prepare("select record from entries").all()){for(const m of JSON.parse(r.record).model||[])if(m.stopReason==="error")n++}console.log(n)' 2>&1)"
done
REMOTE
echo "$out"; cat "$out"
