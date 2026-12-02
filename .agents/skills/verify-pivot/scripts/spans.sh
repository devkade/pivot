#!/usr/bin/env bash
# Pivot's own telemetry spans (pivot.receive, pivot.route, pivot.ticket, pivot.outbox.send, pivot.deliver, pivot.recovery...)
# of the current run, oldest first; saved to <run>/evidence/spans.txt. Works while the host runs and after stop.sh.
#   spans.sh [name-filter, default pivot.%]
source "$(dirname "$0")/env.sh"
RUN="$(resolve_run)"
db="$RUN/pivot/bot/state/telemetry.sqlite"
[[ -f "$db" ]] || db="$RUN/evidence/state/telemetry.sqlite"
[[ -f "$db" ]] || { echo "no telemetry.sqlite for $RUN" >&2; exit 1; }
# Chord 1.5.1 and later store span times in microseconds (`started_us`); a store written before that has `started_ms`.
if [[ "$(sqlite3 -readonly "$db" "select count(*) from pragma_table_info('telemetry_spans') where name = 'started_us'")" == 1 ]]; then
  started=started_us scale=1000000
else
  started=started_ms scale=1000
fi
sqlite3 -readonly "$db" \
  "select datetime($started/$scale,'unixepoch') || ' ' || name || ' ' || coalesce(attributes,'') || ' ' || coalesce(json_extract(status,'$.status'),'')
   from telemetry_spans where name like '${1:-pivot.%}' order by $started" | tee "$RUN/evidence/spans.txt"
