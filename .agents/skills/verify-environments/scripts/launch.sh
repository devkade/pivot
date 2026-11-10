#!/usr/bin/env bash
# Start a sandbox Pivot host under its own PIVOT_HOME: offline (a fake provider, no messenger plugin), empty state.
# Prints the run directory last. Never touches ~/.pivot/bot or ~/.pivot/agent.
# Run directories live under the dev home (~/.pivot-dev/verify-env), never inside prod's ~/.pivot.
source "$(dirname "$0")/env.sh"

if [[ -n "${PIVOT_HOME:-}" ]]; then echo "refusing: PIVOT_HOME is already set in this shell ($PIVOT_HOME)" >&2; exit 1; fi
case "${ENVCHK_ROOT%/}" in
  "$PROD_ROOT"|"$PROD_ROOT"/*) echo "refusing: ENVCHK_ROOT ($ENVCHK_ROOT) is inside prod's home; runs belong under the dev home ($REAL_HOME/.pivot-dev/verify-env)" >&2; exit 1;;
esac
cur="$(readlink "$ENVCHK_ROOT/current" 2>/dev/null || true)"
if [[ -n "$cur" && -d "$cur" && -n "$(run_pid "$cur")" ]]; then echo "refusing: run $cur is still alive; run stop.sh" >&2; exit 1; fi
[[ -d "$REPO/node_modules/@earendil-works" ]] || { echo "refusing: no node_modules in $REPO; run npm ci" >&2; exit 1; }

RUN="$ENVCHK_ROOT/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$RUN/evidence" "$RUN/pivot/bot" "$RUN/pi"
chmod 700 "$RUN" "$RUN/pivot" "$RUN/pivot/bot" "$RUN/pi"

cat > "$RUN/pivot/bot/config.json" <<JSON
{"version":1,"instance":"envchk-sandbox",
 "models":{"main":{"provider":"fake","model":"m"},"executor":{"provider":"fake","model":"m"}},
 "plugins":{},"operator":{"enabled":true}}
JSON
# A sandbox Pi (ADR 0016): its own models.json and auth.json, so the run never reads or writes the operator's ~/.pi/agent.
cat > "$RUN/pi/models.json" <<JSON
{"providers":{"fake":{"baseUrl":"http://127.0.0.1:9/v1","api":"openai-completions","models":[{"id":"m","name":"m","reasoning":false,"contextWindow":8000,"maxTokens":1000}]}}}
JSON
echo '{"fake":{"type":"api_key","key":"sk-fake-not-a-secret"}}' > "$RUN/pi/auth.json"
chmod 600 "$RUN/pi/auth.json"

# What prod holds right now, by name, to prove afterwards that nothing was added or removed.
{ echo "## $PROD_BOT"; ls -1 "$PROD_BOT" 2>/dev/null || true; echo "## $PROD_AGENT"; ls -1 "$PROD_AGENT" 2>/dev/null || true; } > "$RUN/evidence/prod-before.txt"
ls -1 "$PROD_ROOT" 2>/dev/null > "$RUN/evidence/prod-root-before.txt" || true
printf "head=%s\ndirty=%s\nrun=%s\n" "$(git -C "$REPO" rev-parse --short HEAD)" "$(git -C "$REPO" status --porcelain | wc -l | tr -d ' ')" "$RUN" > "$RUN/evidence/meta.txt"

cd "$REPO"
PI_CODING_AGENT_DIR="$RUN/pi" PIVOT_HOME="$RUN/pivot" nohup node packages/host/src/main.ts >> "$RUN/evidence/host.log" 2>&1 < /dev/null &
echo $! > "$RUN/pid"
ln -sfn "$RUN" "$ENVCHK_ROOT/current"

for _ in $(seq 1 30); do
  if grep -q "pivot: open (attempt" "$RUN/evidence/host.log" 2>/dev/null; then echo "ready"; echo "$RUN"; exit 0; fi
  if [[ -z "$(run_pid "$RUN")" ]]; then echo "host exited early:" >&2; tail -n 20 "$RUN/evidence/host.log" >&2; exit 1; fi
  sleep 1
done
echo "timed out waiting for 'pivot: open'" >&2; tail -n 20 "$RUN/evidence/host.log" >&2; exit 1
