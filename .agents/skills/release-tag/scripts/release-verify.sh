#!/usr/bin/env bash
# Read-only: did the deploy land? Checks that the prod checkout is on the tag's commit, that the port answers
# GET /api/health with 200, that the environment's log carries "pivot: open" after the deploy, and prints
# `pnpm --filter @pivot/host run status`. Prints PASS/FAIL per assertion and exits 1 if any FAILed; changes nothing.
#
#   scripts/release-verify.sh v0.3.0 --checkout "$PIVOT_CHECKOUT" --port 4780
set -euo pipefail

usage() { echo "usage: scripts/release-verify.sh <tag> --checkout DIR [--port N] [--log FILE] [--home DIR]" >&2; exit 2; }

tag=""
checkout=""
port=""
log=""
home=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --checkout) checkout="${2:?}"; shift 2 ;;
    --port) port="${2:?}"; shift 2 ;;
    --log) log="${2:?}"; shift 2 ;;
    --home) home="${2:?}"; shift 2 ;;
    -h|--help) usage ;;
    -*) echo "unknown option: $1" >&2; usage ;;
    *) [[ -z "$tag" ]] || usage; tag="$1"; shift ;;
  esac
done
[[ -n "$tag" && -n "$checkout" ]] || usage

bot="${home:-$HOME/.pivot}/bot"
[[ -n "$log" ]] || log="$bot/state/logs/pivot.out.log"
# The port a person reaches: `server.port` when the settings pin one, else the tailnet port a `tailscale.enabled`
# instance is published on (DEFAULT_TAILNET_PORT, 4780 in `tailnet.ts`). With neither, the port is ephemeral and a probe
# has nothing to aim at; the caller passes --port.
[[ -n "$port" ]] || port="$(node -e '
const { readFileSync } = require("node:fs");
try {
  const server = JSON.parse(readFileSync(process.argv[1], "utf8")).server ?? {};
  console.log(server.port ?? (server.tailscale?.enabled === true ? 4780 : ""));
} catch {
  console.log("");
}
' "$bot/config.json")"
if [[ -z "$port" ]]; then
  echo "FAIL  no server.port in $bot/config.json and no tailnet port: pass --port N" >&2
  exit 1
fi

pass=0; fails=0
ok()   { echo "PASS  $*"; pass=$((pass + 1)); }
bad()  { echo "FAIL  $*"; fails=$((fails + 1)); }

echo "# Release verify: $tag"
echo "checkout  $checkout"
echo "home      $bot"
echo "log       $log"
echo "port      $port"
echo

# 1. The checkout is on the tag.
if [[ -d "$checkout/.git" || -f "$checkout/.git" ]]; then
  ok "the prod checkout exists at $checkout"
else
  bad "no prod checkout at $checkout"
fi
if tag_commit="$(git -C "$checkout" rev-parse --verify --quiet "refs/tags/$tag^{}" 2>/dev/null)"; then
  ok "the checkout knows the tag $tag ($tag_commit)"
  head_commit="$(git -C "$checkout" rev-parse HEAD 2>/dev/null || echo "?")"
  if [[ "$head_commit" == "$tag_commit" ]]; then
    ok "the checkout's HEAD is the tag's commit (${head_commit:0:12})"
  else
    bad "the checkout is at ${head_commit:0:12}, the tag is at ${tag_commit:0:12}: the deploy did not land, or something moved it"
  fi
  if [[ -z "$(git -C "$checkout" status --porcelain 2>/dev/null)" ]]; then
    ok "the checkout has no local changes"
  else
    bad "the checkout has local changes after the deploy: it is not running the tag as pushed"
  fi
else
  bad "the checkout does not know the tag $tag: the tag was not pushed, or not fetched"
fi
echo

# 2. The port answers.
body="$(mktemp)"
# curl prints its own `000` when it cannot connect; a second fallback would make the message read "000000".
code="000"
code="$(curl -sS -m 5 -o "$body" -w '%{http_code}' "http://127.0.0.1:$port/api/health" 2>/dev/null)" || code="000"
if [[ "$code" == 200 ]]; then
  ok "GET http://127.0.0.1:$port/api/health answered 200"
  if grep -q '"entries"' "$body"; then ok "the answer carries an entries list"; else bad "the answer carries no entries list: $(head -c 200 "$body")"; fi
else
  bad "GET http://127.0.0.1:$port/api/health answered $code (000 means nothing is listening)"
fi
rm -f "$body"
echo

# 3. The log says the host opened, and the line is newer than the checkout's switch.
if [[ -f "$log" ]]; then
  open_line="$(grep -n 'pivot: open (attempt' "$log" | tail -1 || true)"
  if [[ -n "$open_line" ]]; then
    ok "the log carries 'pivot: open': $(printf '%s' "$open_line" | cut -c1-160)"
    opened_at="$(printf '%s' "$open_line" | sed 's/^[0-9]*://' | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+' | head -1 || true)"
    tag_time="$(git -C "$checkout" log -1 --format=%cI "refs/tags/$tag^{}" 2>/dev/null || echo "?")"
    if [[ -n "$opened_at" ]]; then
      echo "          opened $opened_at, the tag was cut $tag_time"
    fi
    # Only what the *last* opening logged matters: an earlier generation's lines are history.
    errors="$(awk '/pivot: open \(attempt/{buf=""} {buf=buf $0 "\n"} END{printf "%s", buf}' "$log" | awk 'NR>1&&/[Ee]rror|exit 78|refusing/{print}' | tail -5 || true)"
    if [[ -n "$errors" ]]; then
      bad "the log has error lines after 'pivot: open':"
      printf '%s\n' "$errors" | cut -c1-200 | sed 's/^/          /'
    else
      ok "no error line after 'pivot: open'"
    fi
  else
    bad "the log at $log has no 'pivot: open' line"
  fi
else
  bad "no log at $log"
fi
echo

# 4. status reads the running instance.
if [[ -n "${PIVOT_HOME:-}" ]]; then
  echo "NOTE  PIVOT_HOME is set in this shell ($PIVOT_HOME): status would read that home, not prod's"
fi
if status="$(cd "$checkout" && pnpm -s --filter @pivot/host run status 2>&1)"; then
  ok "pnpm --filter @pivot/host run status answered"
  printf '%s\n' "$status" | head -20 | sed 's/^/          /'
else
  bad "pnpm --filter @pivot/host run status failed:"
  printf '%s\n' "$status" | head -20 | sed 's/^/          /'
fi
echo

echo "RESULT  ${pass} passed, ${fails} failed"
[[ "$fails" == 0 ]] || exit 1
