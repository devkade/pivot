#!/bin/bash
# cleanup.sh [--dry] <batch-name>
# Removes the Docker containers, networks and volumes left by this batch's trials, and nothing else: each trial's Compose
# project is named after its trial directory, and only projects with that exact name or that name plus a suffix go.
# Keeps the Harbor job, the bundles (report.py reads their session.json) and $EVIDENCE_ROOT/<batch-name>.
# --dry prints the projects it would remove and removes nothing.
set -euo pipefail
source "$(dirname "$0")/env.sh"
dry=0
[ "${1:-}" = --dry ] && { dry=1; shift; }
[ $# -eq 1 ] || { sed -n '2p' "$0" >&2; exit 2; }
name=$1
job=$(job_of "$name")
[ -n "$job" ] && [ -d "$job" ] || { echo "cleanup: no job recorded for batch $name in $BENCH_HOME/runs.jsonl" >&2; exit 1; }
removed=0
matched=""
# Projects can outlive their containers as volumes or networks, so all three are listed.
projects=$( {
  docker ps -a --filter label=com.docker.compose.project --format '{{.Label "com.docker.compose.project"}}'
  docker network ls --filter label=com.docker.compose.project --format '{{.Label "com.docker.compose.project"}}'
  docker volume ls --filter label=com.docker.compose.project --format '{{.Label "com.docker.compose.project"}}'
} | sort -u)
for trial in "$job"/*/; do
  project=$(compose_project "$(basename "$trial")")
  for p in $projects; do
    case "$p" in "$project" | "$project"-* | "$project"_*) ;; *) continue ;; esac
    matched="$matched $p"
    [ "$dry" = 0 ] || continue
    ids=$(docker ps -aq --filter "label=com.docker.compose.project=$p")
    [ -z "$ids" ] || { docker rm -f $ids >/dev/null; removed=$((removed + $(echo "$ids" | wc -l))); }
    nets=$(docker network ls -q --filter "label=com.docker.compose.project=$p")
    [ -z "$nets" ] || docker network rm $nets >/dev/null
    vols=$(docker volume ls -q --filter "label=com.docker.compose.project=$p")
    [ -z "$vols" ] || docker volume rm $vols >/dev/null
  done
done
if [ "$dry" = 1 ]; then echo "cleanup --dry: would remove projects:${matched:- none}"; exit 0; fi
echo "cleanup: removed $removed container(s) of batch $name (projects:${matched:- none}); kept $job and $EVIDENCE_ROOT/$name"
