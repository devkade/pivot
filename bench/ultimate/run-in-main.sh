#!/bin/bash
# Runs one bundle's item through Ultimate in the bundle's `main` service (the U arm's counterpart of
# bench/harbor/run-in-main.sh). The model proxy listens on the host's loopback and refuses a request whose Host is not
# loopback, so socat gives Ultimate a loopback port that forwards to the host.
set -u
socat TCP-LISTEN:10100,bind=127.0.0.1,fork,reuseaddr TCP:host.docker.internal:10100 &
out=/logs/agent/ultimate
mkdir -p "$out"
# Every agent, subagent and background call on the measured model, the way Ultimate's own previews pin one model.
export ULTIMATE_MODEL=opencodex/combo/deepseek-v4.1-flash
node /opt/ubench/drive.ts --script /bench/session.json --out "$out"
status=$?
# Once the run is over: the items' own collect hooks (make_bundle.py writes them), as for Pivot.
bash /bench/collect.sh
exit $status
