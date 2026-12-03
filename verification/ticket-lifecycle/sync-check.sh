#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

SYNC=24d2df34722c9d08d2b3a85ada3cc3f0c2af2cac
changed="$(git diff --name-only "$SYNC" -- \
  packages/core/src/{assignment,create-ticket,deliver,executor-sessions,outbox,receive,recovery,report,runtime,stop,ticket-lookup,ticket-task}.ts \
  packages/host/src/server/handle.ts extensions/messenger/src)"
if [[ -n "$changed" ]]; then
  printf 'Review model drift since %s:\n%s\n' "$SYNC" "$changed"
  exit 1
fi
printf 'No modeled source files changed since %s\n' "$SYNC"
