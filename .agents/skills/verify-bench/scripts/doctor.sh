#!/bin/bash
# Read-only: is this machine worth running a bench batch on? Prints one ok/warn/FAIL line per check; exits 1 on any FAIL.
# The model check sends one request of a few tokens to the proxy; nothing else is written or started.
set -u
source "$(dirname "$0")/env.sh"
fails=0
ok() { echo "ok    $*"; }
warn() { echo "warn  $*"; }
bad() { echo "FAIL  $*"; fails=$((fails + 1)); }

if docker info >/dev/null 2>&1; then
  ok "docker: $(docker info --format '{{.NCPU}} CPUs, {{.MemTotal}} bytes')"
else
  bad "docker: daemon not reachable"
fi

v=$(harbor --version 2>/dev/null | head -1)
if [ "$v" = "$HARBOR_VERSION" ]; then ok "harbor $v"; else bad "harbor: '$v', want $HARBOR_VERSION (uv tool install harbor==$HARBOR_VERSION)"; fi

code=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$PROXY_URL/models")
if [ "$code" = 200 ]; then ok "proxy $PROXY_URL/models answers 200"; else bad "proxy $PROXY_URL/models: '$code' (the opencodex proxy must listen on the host loopback)"; fi

# A /models 200 does not prove the run's model answers: one hung request ended a whole session (first-run-30, photonic).
key=$(python3 -c "import json,os; m=json.load(open(os.path.expanduser('~/.pi/agent/models.json'))); print(m.get('providers', m)['opencodex'].get('apiKey',''))" 2>/dev/null)
started=$(date +%s)
reply=$(curl -s -m 90 "$PROXY_URL/chat/completions" -H 'content-type: application/json' -H "authorization: Bearer $key" \
  -d "{\"model\":\"$BENCH_MODEL\",\"max_tokens\":8,\"messages\":[{\"role\":\"user\",\"content\":\"Say ok.\"}]}")
took=$(($(date +%s) - started))
if echo "$reply" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d['choices']" 2>/dev/null; then
  ok "model $BENCH_MODEL answered in ${took}s"
else
  bad "model $BENCH_MODEL: no answer in ${took}s: $(echo "$reply" | head -c 200)"
fi

want=$(expected_tag)
if docker image inspect "$want" >/dev/null 2>&1; then
  ok "image $want exists (this checkout)"
else
  bad "image $want missing: the checkout changed since the last build; run launch.sh"
fi
latest=$(docker image inspect -f '{{.Id}}' pivot-bench-main:latest 2>/dev/null)
mine=$(docker image inspect -f '{{.Id}}' "$want" 2>/dev/null)
if [ -n "$mine" ] && [ "$latest" != "$mine" ]; then warn "pivot-bench-main:latest is another build; run.sh passes the exact tag, never :latest"; fi

if (cd "$REPO" && node --test bench/runner/*.test.ts >/dev/null 2>&1); then ok "runner offline tests pass"; else bad "runner offline tests fail: node --test bench/runner/*.test.ts"; fi

# Other trials share the CPUs; the session's limit is a wall clock, so load changes which items end as deadline.
others=$(docker ps --filter label=com.docker.compose.project --format '{{.Label "com.docker.compose.project"}}' | sort -u | grep -c . || true)
if [ "$others" = 0 ]; then ok "no Compose projects running"; else warn "$others Compose project(s) running: another batch or gate shares this machine; leave them alone"; fi

[ "$fails" = 0 ] || exit 1
