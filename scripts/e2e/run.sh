#!/bin/sh
# Runs both end-to-end suites against the production image, with a throwaway
# Postgres and Garage next to it. Needs Docker and an installed node_modules
# (`bun install`). Everything it starts is removed again when it exits.
#
#   scripts/e2e/run.sh              # builds the image from this checkout
#   IMAGE=ghcr.io/…:1.2.3 scripts/e2e/run.sh   # tests an image you already have
#
# Nothing is published on the host: the suites run in a container on the same
# private network as the server, so the signed URLs they are handed resolve.
set -eu

cd "$(dirname "$0")/../.."

id="pastehere-e2e-$$"
image="${IMAGE:-}"
built=""

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- server log ---"
    docker logs "$id-app" 2>&1 | tail -n 60 || true
  fi
  docker rm -f "$id-app" "$id-db" "$id-s3" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  if [ -n "$built" ]; then docker rmi "$built" >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT INT TERM

# The Garage version compose.yml runs, so the suites test that one.
garage_image() {
  sed -n 's/^ *image: *\(dxflrs\/garage:[^ ]*\).*/\1/p' compose.yml
}

if [ -z "$image" ]; then
  image="$id-image"
  built="$image"
  echo "--- building the image ---"
  docker build -q -t "$image" .
fi

db_url="postgresql://pastehere:e2e@$id-db:5432/pastehere"

# Garage the way compose.yml runs it: selfhost/garage.toml, secrets from the
# environment, set up by selfhost/garage-init.mjs. The server reaches it
# directly, as with an external store, so files.mjs also checks bucket CORS.
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
key_id="GK$(hex 12)"
key_secret=$(hex 32)
admin_token=$(hex 32)
s3_env="-e S3_ENDPOINT=http://$id-s3:3900 -e S3_REGION=garage -e S3_ACCESS_KEY_ID=$key_id -e S3_SECRET_ACCESS_KEY=$key_secret -e S3_BUCKET=pastehere-files"

docker network create "$id" >/dev/null
docker run -d --name "$id-db" --network "$id" \
  -e POSTGRES_USER=pastehere -e POSTGRES_PASSWORD=e2e -e POSTGRES_DB=pastehere \
  postgres:17-alpine >/dev/null
docker run -d --name "$id-s3" --network "$id" \
  -e GARAGE_RPC_SECRET="$(hex 32)" -e GARAGE_ADMIN_TOKEN="$admin_token" \
  -v "$PWD/selfhost/garage.toml:/etc/garage.toml:ro" \
  "$(garage_image)" >/dev/null
# shellcheck disable=SC2086
docker run -d --name "$id-app" --network "$id" \
  -e DATABASE_URL="$db_url" -e SITE_URL=http://localhost:3000 $s3_env \
  "$image" >/dev/null

# The suites, in a container on the same network. The checkout is mounted
# read-only; they only need the scripts and node_modules.
# shellcheck disable=SC2086
run() {
  docker run --rm --network "$id" -v "$PWD:/src:ro" -w /src \
    -e BASE="http://$id-app:3000" -e DATABASE_URL="$db_url" $s3_env \
    node:24-slim "$@"
}

echo "--- waiting for the server ---"
run node -e '
  const base = process.env.BASE;
  const deadline = Date.now() + 90_000;
  for (;;) {
    const ok = await fetch(base + "/api/health").then((r) => r.ok, () => false);
    if (ok) break;
    if (Date.now() > deadline) { console.error("server did not become healthy"); process.exit(1); }
    await new Promise((r) => setTimeout(r, 1000));
  }
' --input-type=module

echo "--- setting up Garage ---"
run sh -c "GARAGE_ADMIN_URL=http://$id-s3:3903 GARAGE_ADMIN_TOKEN=$admin_token node selfhost/garage-init.mjs"
run node scripts/e2e/set-cors.mjs

echo "--- api ---"
run node scripts/e2e/api.mjs
echo "--- files ---"
run node scripts/e2e/files.mjs
