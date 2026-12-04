#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

SYNC=9815d6d06e85008d5d5e2afa120f77643bcbdfef
changed="$(git diff --name-only "$SYNC" -- \
  packages/core/src/{assignment,create-ticket,deliver,executor-sessions,outbox,receive,recovery,report,runtime,stop,ticket-lookup,ticket-task}.ts \
  packages/host/src/server/handle.ts packages/console/src/state/actions/conversation.ts extensions/messenger/src)"
if [[ -n "$changed" ]]; then
  printf 'Review model drift since %s:\n%s\n' "$SYNC" "$changed"
  exit 1
fi
printf 'No modeled source files changed since %s\n' "$SYNC"
