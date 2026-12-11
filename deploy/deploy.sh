#!/usr/bin/env bash
# ============================================================================
# DEPLOY: build the latest main into a new release, then switch to it
#
# Runs on the server as `deploy`. GitHub Actions calls it on every push to
# main (its SSH key is pinned to this script and can run nothing else); run
# it by hand the same way:
#
#     /usr/local/bin/docsays-deploy
#
# Only the API is deployed here. The web app runs on Vercel and forwards
# /api/* to https://docsays-api.astrylx.com.
#
# Layout under /var/www/docsays:
#     repo/                  a clone of the repo, only ever fast-forwarded
#     releases/<stamp-sha>/  one exported commit per deploy, built in place
#     current -> releases/…  what pm2 serves
#     shared/api.env         production settings and keys, linked into each release as .env
#     shared/models/         the local embedding and reranking models, downloaded once
#
# The database is the docsays-postgres container (see deploy/postgres). Uploaded
# files live in it too (DECISIONS D16), so there is no file folder to keep.
#
# Nothing live is touched until the new release has built, migrated and passed
# its health check, so a failed deploy leaves the API as it was.
# ============================================================================
set -euo pipefail

ROOT=/var/www/docsays
BRANCH=main
KEEP=3
API_PORT=4310
export PATH="$HOME/.local/bin:$PATH"
export CI=true
cd "$ROOT"

log() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

# One deploy at a time: a second push waits for the first rather than racing it.
exec 9>/tmp/docsays-deploy.lock
flock 9

log "Fetching $BRANCH"
git -C "$ROOT/repo" fetch --quiet origin "$BRANCH"
SHA=$(git -C "$ROOT/repo" rev-parse --short "origin/$BRANCH")
# The live release, if there is one (none on the very first deploy).
PREVIOUS=""
if [ -L "$ROOT/current" ]; then
    PREVIOUS=$(readlink -e "$ROOT/current" 2>/dev/null || true)
    [ -d "$PREVIOUS/api" ] || PREVIOUS=""
fi
RELEASE="$ROOT/releases/$(date +%Y%m%d-%H%M%S)-$SHA"

mkdir -p "$RELEASE"
git -C "$ROOT/repo" archive "origin/$BRANCH" | tar -x -C "$RELEASE"
# The API looks for .env next to its bundle and up to three folders above it.
ln -sfn "$ROOT/shared/api.env" "$RELEASE/.env"

fail() {
    log "Deploy of $SHA failed: the live API was not changed"
    rm -rf "$RELEASE"
    exit 1
}
trap fail ERR

log "API: install and build"
cd "$RELEASE"
# Only the API and the shared package it bundles; the web app is built by Vercel.
pnpm install --frozen-lockfile --filter "@docsays/api..."
pnpm --filter @docsays/api run build

log "API: local models (downloaded once into shared/models)"
MODEL_CACHE_DIR="$ROOT/shared/models" pnpm --filter @docsays/api run models >/dev/null

log "Database: migrations"
# Runs with the owner connection from .env; also re-asserts the docsays_app role.
(cd "$RELEASE/api" && node dist/migrate.js)

trap - ERR

switch_to() {
    ln -sfn "$1" "$ROOT/current.next"
    mv -T "$ROOT/current.next" "$ROOT/current"
    pm2 startOrReload "$ROOT/current/deploy/ecosystem.config.cjs" --update-env >/dev/null
}

log "Switching to $SHA"
switch_to "$RELEASE"
pm2 save >/dev/null

healthy() {
    for _ in $(seq 1 45); do
        if curl -fsS "http://127.0.0.1:$API_PORT/api/health" 2>/dev/null | grep -q '"status":"ok"'; then
            return 0
        fi
        sleep 2
    done
    return 1
}

if ! healthy; then
    log "Health check failed: rolling back"
    pm2 logs docsays-api --lines 30 --nostream || true
    if [ -n "$PREVIOUS" ]; then
        switch_to "$PREVIOUS"
    else
        echo "No earlier release to go back to. Logs: pm2 logs docsays-api"
    fi
    exit 1
fi

log "Live: $SHA"

# Keep the last few releases for a quick manual rollback; drop the rest.
ls -1dt "$ROOT"/releases/*/ | tail -n +$((KEEP + 1)) | xargs -r rm -rf
