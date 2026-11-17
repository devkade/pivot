#!/bin/bash
# Spike for re-adopting jobs after Pivot dies (.scratch/main-never-blocks/issues/02).
# Case 1: the parent is SIGKILLed by pid, as the supervisor does (packages/host/src/supervisor.ts:250-274).
# Case 2: the parent runs as a launchd agent and is booted out, as a deploy or `launchctl` stop does.
# Each case reports whether the piped job and the file job outlived the parent and whether the file job finished.
set -u
NODE=${NODE:-node}
HERE=$(cd "$(dirname "$0")" && pwd)

alive() { kill -0 "$1" 2>/dev/null && echo alive || echo dead; }
pid_of() { python3 -c "import json,sys;print(json.load(open(sys.argv[1]))[sys.argv[2]])" "$1/pids.json" "$2"; }

report() {
  local dir=$1
  local piped file
  piped=$(pid_of "$dir" piped); file=$(pid_of "$dir" file)
  echo "  1 s after parent death: piped=$(alive "$piped") file=$(alive "$file")"
  sleep 7
  echo "  after the jobs' 6 s:   file.out lines=$(wc -l < "$dir/file.out" | tr -d ' ') file.exit=$(cat "$dir/file.exit" 2>/dev/null || echo missing)"
  echo "  start time check (pid reuse guard): $(ps -o lstart= -p "$file" 2>/dev/null || echo 'gone (expected)')"
}

echo "case 1: supervisor-style SIGKILL of the parent pid"
D1=$(mktemp -d)
"$NODE" "$HERE/reattach-parent.mjs" "$D1" &
sleep 1
kill -9 "$(pid_of "$D1" parent)"
sleep 1
report "$D1"

echo "case 2: launchd agent booted out"
D2=$(mktemp -d)
LABEL=ai.pivot.spike.reattach
PLIST="$D2/$LABEL.plist"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$(command -v "$NODE")</string><string>$HERE/reattach-parent.mjs</string><string>$D2</string></array>
  <key>RunAtLoad</key><true/>
  <key>ExitTimeOut</key><integer>5</integer>
</dict></plist>
EOF
launchctl bootstrap "gui/$(id -u)" "$PLIST"
for _ in $(seq 1 20); do [ -f "$D2/pids.json" ] && break; sleep 0.2; done
sleep 1
launchctl bootout "gui/$(id -u)/$LABEL"
sleep 1
echo "  parent=$(alive "$(pid_of "$D2" parent)")"
report "$D2"
