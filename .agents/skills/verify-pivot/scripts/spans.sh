#!/usr/bin/env bash
# Pivot's own telemetry spans (pivot.receive, pivot.route, pivot.ticket, pivot.outbox.send, pivot.deliver, pivot.recovery...)
# of the current run, oldest first; saved to <run>/evidence/spans.txt. Works while the host runs and after stop.sh.
#   spans.sh [name-filter, default pivot.%]
source "$(dirname "$0")/env.sh"
RUN="$(resolve_run)"
db="$RUN/pivot/bot/state/telemetry.sqlite"
[[ -f "$db" ]] || db="$RUN/evidence/state/telemetry.sqlite"
[[ -f "$db" ]] || { echo "no telemetry.sqlite for $RUN" >&2; exit 1; }
sqlite3 -readonly "$db" \
  "select datetime(started_ms/1000,'unixepoch') || ' ' || name || ' ' || coalesce(attributes,'') || ' ' || coalesce(json_extract(status,'$.status'),'')
   from telemetry_spans where name like '${1:-pivot.%}' order by started_ms" | tee "$RUN/evidence/spans.txt"
