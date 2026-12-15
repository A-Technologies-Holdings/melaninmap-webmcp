#!/usr/bin/env bash
# Check the committed tree without touching the checkout's dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:-all}
case "$mode" in
  all|host|linux|release) ;;
  *) echo 'Usage: npm run verify -- [all|host|linux|release] [base-ref]' >&2; exit 2 ;;
esac
if [[ $# -gt 2 ]]; then echo 'Unexpected arguments' >&2; exit 2; fi
node -e 'if (Number(process.versions.node.split(".")[0]) < 22) throw Error("Node 22+ required")'
head=$(git rev-parse --verify HEAD)
base=$(git merge-base "$head" "$(git rev-parse --verify --end-of-options "${2:-origin/main}^{commit}")")
status=$(git -c core.fsmonitor=false status --porcelain --untracked-files=normal)
if [[ -n "$status" ]]; then
  echo 'Commit or set aside local edits before verifying the PR commit.' >&2
  exit 1
fi
if [[ "$base" == "$head" ]]; then
  echo 'Empty DCO range. Supply the pre-merge base commit as the second argument.' >&2
  exit 1
fi
printf 'Verifying %s against %s (%s)\n' "$head" "$base" "$mode"
DCO_BASE="$base" node scripts/check-dco.mjs

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
git archive --format=tar "$head" > "$scratch/source.tar"
if [[ "$mode" != linux ]]; then
  mkdir "$scratch/host"
  tar -xf "$scratch/source.tar" -C "$scratch/host"
  (
    cd "$scratch/host"
    export CI=true
    unset PLAYWRIGHT_CHANNEL
    if [[ "$(uname -s)" == Darwin ]]; then
      # macOS protects Downloads under a profile root from shell cleanup.
      # Keep the browser home in the per-user cache, outside the archive.
      export CFFIXED_USER_HOME="$HOME/Library/Caches/WebMCP-Consent/browser-home"
      mkdir -p "$CFFIXED_USER_HOME/Library/Application Support/Firefox/Profiles"
    fi
    node --version
    npm ci --ignore-scripts
    npm run check
    npx --no-install playwright install chromium firefox webkit
    npm run test:browser -- --workers=4
  )
fi
if [[ "$mode" != host ]]; then
  # Node 22.23.1, Debian Bookworm. No host paths or application secrets mounted.
  image=node@sha256:5647be709086c696ff32edaaf1c70cd26d1da6ab2b39c32f3c7b4c4a31957e37
  docker run --rm -i --shm-size=512m -e CI=true -w /work "$image" bash -ec '
    tar -xf -
    node --version
    npm ci --ignore-scripts
    npm run check
    npx --no-install playwright install --with-deps chromium
    npm run test:browser -- --project=chromium --project=chromium-webmcp
  ' < "$scratch/source.tar"
fi
# Draft monitoring is a separate release check from browser compatibility.
if [[ "$mode" == release ]]; then
  (cd "$scratch/host" && npm run check:spec)
fi
if [[ "$(git rev-parse HEAD)" != "$head" ]]; then
  echo 'HEAD changed during verification. Recheck the current commit.' >&2
  exit 1
fi
printf 'PASS %s at %s (base %s)\n' "$mode" "$head" "$base"
