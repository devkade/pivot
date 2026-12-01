#!/bin/bash
# Usage: sample-docker.sh <output tsv> [every seconds]
# Samples container CPU/memory and the Docker VM's memory and swap every $2 seconds (default 30) into $1. A vm line
# reads "Mem: total used Swap: total used <OOM lines in the VM kernel log> <available MB>" (the last field since 04:30
# on 2026-11-25; dmesg needs --privileged, so OOM counts before then read 0 whatever happened).
out=$1; every=${2:-30}
while :; do
  ts=$(date +%FT%T)
  docker stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' | sed "s/^/$ts\tc\t/" >> "$out"
  docker run --rm --privileged --network none alpine sh -c 'free -m | awk "/Mem|Swap/{print \$1, \$2, \$3}"; dmesg 2>/dev/null | grep -ci "out of memory"; free -m | awk "/Mem/{print \$7}"' 2>/dev/null | tr '\n' ' ' | sed "s/^/$ts\tvm\t/;s/$/\n/" >> "$out"
  sleep "$every"
done
