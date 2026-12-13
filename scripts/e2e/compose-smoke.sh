#!/bin/sh
# Starts the self-hosting stack exactly as compose.yml defines it (app,
# Postgres, the bundled Garage, its setup step and Caddy) from an image built
# from this checkout, with a .env made by selfhost/configure.sh, and checks a
# file can go through Caddy into Garage and back. Caddy runs as
# compose.behind-proxy.yml sets it up, since there is no real domain to get a
# certificate for.
#
#   scripts/e2e/compose-smoke.sh
#   IMAGE_TAG=1.2.3 scripts/e2e/compose-smoke.sh   # an image you already have
#
# Needs Docker with Compose 2.24 or newer. Removes everything it started.
set -eu

cd "$(dirname "$0")/../.."

project="pastehere-smoke-$$"
tmp=$(mktemp -d)
port=${SMOKE_PORT:-38080}
domain=smoke.pastehere.test
tag=${IMAGE_TAG:-}
built=""

compose() {
  docker compose -p "$project" --env-file "$tmp/.env" \
    -f compose.yml -f compose.behind-proxy.yml "$@"
}

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- logs ---"
    compose logs --no-color --tail 40 2>&1 || true
  fi
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  if [ -n "$built" ]; then docker rmi "$built" >/dev/null 2>&1 || true; fi
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT INT TERM

if [ -z "$tag" ]; then
  tag="smoke-$$"
  built="ghcr.io/pastehere-app/pastehere.app:$tag"
  echo "--- building the image ---"
  docker build -q -t "$built" . >/dev/null
fi

selfhost/configure.sh "$domain" "$tmp/.env" >/dev/null
{
  echo "PASTEHERE_VERSION=$tag"
  echo "APP_PORT=$port"
} >> "$tmp/.env"

echo "--- starting the stack ---"
compose up -d --wait --wait-timeout 180 --pull missing

echo "--- checks ---"
docker run --rm --network host -v "$PWD:/src:ro" -w /src \
  -e BASE="http://127.0.0.1:$port" -e DOMAIN="$domain" \
  node:24-slim node scripts/e2e/compose-smoke.mjs

echo "--- restarting: setup must be repeatable ---"
compose restart garage-init app >/dev/null
compose up -d --wait --wait-timeout 120 --pull missing
docker run --rm --network host -v "$PWD:/src:ro" -w /src \
  -e BASE="http://127.0.0.1:$port" -e DOMAIN="$domain" \
  node:24-slim node scripts/e2e/compose-smoke.mjs
