#!/usr/bin/env bash
# Read-only: is the current verify run worth driving? Exits 1 on the first failing check.
source "$(dirname "$0")/env.sh"
RUN="$(resolve_run)"
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; exit 1; }

pid="$(run_pid "$RUN")"
[[ -n "$pid" ]] && ok "host pid $pid (PIVOT_HOME=$RUN/pivot)" || bad "no host process for $RUN (launch.sh)"
grep -q "pivot: open (attempt" "$RUN/evidence/host.log" && ok "host opened" || bad "host never logged 'pivot: open'"
# Only the host started last counts: earlier lines belong to a crash.sh/restart cycle.
last="$(awk '/^--- restart/{buf=""} {buf=buf $0 "\n"} END{printf "%s", buf}' "$RUN/evidence/host.log")"
if echo "$last" | grep -q "giving up\|session failed"; then bad "host log has failures: $(echo "$last" | grep -m1 'giving up\|session failed')"; fi
ok "no session failures in host.log"

head_now="$(git -C "$REPO" rev-parse --short HEAD)"
head_run="$(sed -n 's/^head=//p' "$RUN/evidence/meta.txt" | tail -1)"
[[ "$head_now" == "$head_run" ]] && ok "running HEAD $head_run" || echo "warn host runs $head_run but checkout is $head_now: relaunch to test the new code"

[[ "$(json_get "$RUN/config.json" extensions.discord.settings.channelId)" == "$VERIFY_CHANNEL" && "$VERIFY_CHANNEL" != "$DEV_CHANNEL" && "$VERIFY_CHANNEL" != "$LIVE_CHANNEL" ]] && ok "watches the verify channel ($VERIFY_CHANNEL), live watches $LIVE_CHANNEL, standing dev watches $DEV_CHANNEL" || bad "run config does not watch $VERIFY_CHANNEL"
[[ "$(json_get "$RUN/config.json" extensions.discord.settings.botId)" == "$PIVOT_BOT" && "$PIVOT_BOT" != "$LIVE_BOT" ]] && ok "runs as the dev bot $PIVOT_BOT, live runs as $LIVE_BOT" || bad "run config bot is not $PIVOT_BOT, or equals the live bot"

who="$(agent-discordbot --bot "$PIVOT_BOT" whoami 2>&1)"; echo "$who" | grep -q "\"id\":\"$PIVOT_BOT\"" && ok "dev bot token valid" || bad "dev bot: $who"
if who="$(agent-discordbot --bot "$DRIVER_BOT" whoami 2>&1)" && echo "$who" | grep -q "\"id\":\"$DRIVER_BOT\""; then
  ok "driver bot token valid"
else
  bad "driver bot: $who"
fi
agent-discordbot --bot "$DRIVER_BOT" message list "$VERIFY_CHANNEL" --limit 1 >/dev/null 2>&1 && ok "driver can read the verify channel" || bad "driver cannot read the verify channel"

# The chosen providers live in Pi's models.json; only their id and baseUrl are read, never a key.
PI_MODELS="${PI_CODING_AGENT_DIR:-$REAL_HOME/.pi/agent}/models.json"
for p in $(node -e 'const fs=require("fs"); const c=require(process.argv[1]); const pi=fs.existsSync(process.argv[2])?JSON.parse(fs.readFileSync(process.argv[2],"utf8")).providers??{}:{}; for (const id of new Set([c.models.main.provider,c.models.executor.provider])) if (pi[id]?.baseUrl) console.log(id+"="+pi[id].baseUrl)' "$RUN/config.json" "$PI_MODELS"); do
  code="$(curl -s -m 5 -o /dev/null -w '%{http_code}' "${p#*=}/models" || true)"
  [[ "$code" == 200 ]] && ok "provider ${p%%=*} answers ($code)" || bad "provider ${p%%=*} at ${p#*=} returned '$code'"
done

# Runs an older version left in prod's home are only evidence, and this skill never deletes them: list them.
for d in "$PROD_ROOT/verify" "$PROD_ROOT/verify-env"; do
  [[ -d "$d" ]] || continue
  echo "info  old verification runs under prod's home: $d ($(ls -1 "$d" 2>/dev/null | wc -l | tr -d ' ') entries; delete by hand, never by a script)"
done
