#!/usr/bin/env bash
# Keep this entry point outside ~/pivot-prod: older release tags do not ship it.
set -euo pipefail

usage() {
  printf 'usage: pivot-release install | update [vX.Y.Z] | status | --version\n'
}

die() {
  printf 'pivot-release: %s\n' "$*" >&2
  exit 1
}

stable_tag_re='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
command_name="${1:-}"
requested="${2:-}"
case "$command_name" in
  install|status|--version) [[ $# == 1 ]] || { usage >&2; exit 2; } ;;
  update)
    if [[ $# -gt 2 || ( $# == 2 && ! "$requested" =~ $stable_tag_re ) ]]; then
      usage >&2
      exit 2
    fi
    ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

[[ -z "${PIVOT_HOME:-}" ]] || die 'unset PIVOT_HOME; this command only targets the default instance'
[[ -z "${PIVOT_CONFIG:-}" ]] || die 'unset PIVOT_CONFIG; this command only targets the default config'
[[ "${HOME:-}" = /* ]] || die 'HOME must be an absolute path'
repo="$(cd "$HOME" && pwd -P)/pivot-prod"
upstream='https://github.com/devkade/pivot.git'
label='ai.pivot.bot'
target="gui/$(id -u)/$label"
plist="$HOME/Library/LaunchAgents/$label.plist"
config="$HOME/.pivot/bot/config.json"
log="$HOME/.pivot/bot/state/logs/pivot.out.log"

require_checkout() {
  [[ ! -L "$repo" && -d "$repo/.git" ]] || die "expected a standalone Pivot clone at $repo"
  cd "$repo"
  local origin
  origin="$(git config --get remote.origin.url)" || die 'the checkout has no origin'
  case "$origin" in
    "$upstream"|https://github.com/devkade/pivot|git@github.com:devkade/pivot.git|git@github.com:devkade/pivot|ssh://git@github.com/devkade/pivot.git|ssh://git@github.com/devkade/pivot) ;;
    *) die 'the checkout origin is not devkade/pivot' ;;
  esac
}

require_clean() {
  local changes
  changes="$(git status --porcelain)"
  [[ -z "$changes" ]] || die 'the prod checkout has local changes'
}

# The repo publishes releases as stable git tags. Select from the remote, not stale local tags or the default branch.
select_release() {
  local remote="$1" refs ref oid
  refs="$(git ls-remote --quiet --tags --refs --sort=-version:refname "$remote")" || die 'could not read remote release tags (check Git access)'
  while read -r oid ref; do
    tag="${ref#refs/tags/}"
    if [[ "$tag" =~ $stable_tag_re && ( -z "$requested" || "$tag" == "$requested" ) ]]; then
      tag_oid="$oid"
      return
    fi
  done <<< "$refs"
  if [[ -n "$requested" ]]; then die "no remote release tag $requested"; fi
  die 'no stable release tags found'
}

checkout_tag() {
  local tags candidate
  tags="$(git tag --points-at HEAD --sort=-version:refname)"
  while read -r candidate; do
    if [[ "$candidate" =~ $stable_tag_re ]]; then
      printf '%s\n' "$candidate"
      return
    fi
  done <<< "$tags"
}

version() {
  local release sha
  sha="$(git rev-parse --short HEAD)"
  release="$(checkout_tag)"
  printf 'checkout: %s (%s)\n' "${release:-untagged}" "$sha"
}

require_launchctl() {
  command -v launchctl >/dev/null || die 'launchctl is required; run this on macOS as the logged-in user'
}

uses_checkout() {
  printf '%s\n' "$1" | PIVOT_CHECKOUT="$repo" awk '
    sub(/^[[:space:]]*working directory = /, "") && $0 == ENVIRON["PIVOT_CHECKOUT"] { found = 1 }
    END { exit !found }
  '
}

install() {
  local major
  require_launchctl
  if [[ -e "$plist" || -L "$plist" ]] || launchctl print "$target" >/dev/null 2>&1; then
    die 'a Pivot LaunchAgent already exists; run status or see First time on prod in docs/environments.md'
  fi
  major="$(node -p 'process.versions.node.split(".")[0]')" || die 'Node.js 24 or newer is required'
  [[ "$major" =~ ^[0-9]+$ && "$major" -ge 24 ]] || die 'Node.js 24 or newer is required'
  command -v npm >/dev/null || die 'npm is required'

  if [[ ! -e "$repo" && ! -L "$repo" ]]; then
    select_release "$upstream"
    git clone --branch "$tag" -- "$upstream" "$repo"
    [[ "$(git -C "$repo" rev-parse --verify "refs/tags/$tag")" == "$tag_oid" ]] || die "release tag $tag changed while cloning"
    git -C "$repo" checkout --quiet --detach "refs/tags/$tag"
  fi
  require_checkout
  require_clean
  # Resume the release already cloned, even if a new tag was published during manual setup.
  tag="$(checkout_tag)"
  [[ -n "$tag" ]] || die 'the checkout must be pinned to a stable release tag'
  npm ci --ignore-scripts
  if [[ ! -f "$config" ]]; then
    mkdir -p -m 700 "$(dirname "$config")"
    die "log in to the model provider with pi, put config.json at $config, then rerun pivot-release install"
  fi
  if ! npm run check-config -w @pivot/host; then
    die 'fix the configuration or model login reported above, then rerun pivot-release install'
  fi
  npm run launchd -w @pivot/host -- install --yes
  version
  printf 'LaunchAgent installed; watch for pivot: open in %s\n' "$log"
}

update() {
  local service plist_repo local_oid
  require_checkout
  require_clean
  require_launchctl
  [[ -f "$plist" ]] || die 'the Pivot LaunchAgent plist is missing; run install first'
  service="$(launchctl print "$target" 2>/dev/null)" || die 'the Pivot LaunchAgent is not loaded; load it before updating'
  uses_checkout "$service" || die "the loaded Pivot LaunchAgent does not point at $repo"
  # Rollback bootstraps the plist from disk, which must also point at this checkout.
  plist_repo="$(plutil -extract WorkingDirectory raw -o - "$plist")" || die 'could not read the Pivot LaunchAgent plist'
  [[ "$plist_repo" == "$repo" ]] || die "the Pivot LaunchAgent plist does not point at $repo"
  select_release origin
  local_oid="$(git rev-parse --verify --quiet "refs/tags/$tag" || true)"
  if [[ -n "$local_oid" && "$local_oid" != "$tag_oid" ]]; then
    die "local tag $tag differs from origin; refusing to deploy a moved tag"
  fi
  if [[ "$local_oid" == "$tag_oid" && "$(git rev-parse "refs/tags/$tag^{commit}")" == "$(git rev-parse HEAD)" ]]; then
    printf 'already on %s\n' "$tag"
    version
    return
  fi
  exec bash scripts/deploy.sh "$tag"
}

status() {
  local service
  require_checkout
  version
  require_launchctl
  if ! service="$(launchctl print "$target" 2>/dev/null)"; then
    printf 'LaunchAgent: not loaded (%s)\n' "$target"
    return 1
  fi
  if ! uses_checkout "$service"; then
    die "the loaded Pivot LaunchAgent does not point at $repo"
  fi
  printf 'LaunchAgent: %s\n' "$target"
  printf '%s\n' "$service" | awk '/^[[:space:]]*(state|pid|last exit code) = / { print }'
}

case "$command_name" in
  install) install ;;
  update) update ;;
  status) status ;;
  --version) require_checkout; version ;;
esac
