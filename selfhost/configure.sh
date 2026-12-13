#!/bin/sh
# Writes the .env file compose.yml needs, with fresh random secrets:
#
#   selfhost/configure.sh clip.example.com
#
# The only thing to supply is the domain. Run it once: it will not replace an
# existing .env, because the database and the file store keep the secrets they
# were first started with. Optional settings are in the file, commented out.
#
# A second argument writes somewhere other than .env.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")

usage() {
  echo "usage: $0 <domain> [file]" >&2
  echo "example: $0 clip.example.com" >&2
  exit 2
}

[ $# -ge 1 ] && [ $# -le 2 ] || usage
domain=$1
out=${2:-$root/.env}

case $domain in
  http://* | https://*)
    echo "Give the domain alone, without http:// or https://." >&2
    exit 2 ;;
  */* | *" "* | "" | .* | *.)
    echo "\"$domain\" does not look like a domain name." >&2
    exit 2 ;;
  *.*) ;;
  *)
    echo "\"$domain\" does not look like a public domain name (it has no dot)." >&2
    exit 2 ;;
esac

if [ -e "$out" ]; then
  echo "$out already exists; not replacing it." >&2
  echo "Its secrets are the ones your database and file store were created with." >&2
  exit 1
fi

# n random bytes as lowercase hex.
hex() {
  od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'
}

umask 077
sed \
  -e "s|^DOMAIN=.*|DOMAIN=$domain|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(hex 24)|" \
  -e "s|^S3_ACCESS_KEY_ID=.*|S3_ACCESS_KEY_ID=GK$(hex 12)|" \
  -e "s|^S3_SECRET_ACCESS_KEY=.*|S3_SECRET_ACCESS_KEY=$(hex 32)|" \
  -e "s|^GARAGE_RPC_SECRET=.*|GARAGE_RPC_SECRET=$(hex 32)|" \
  -e "s|^GARAGE_ADMIN_TOKEN=.*|GARAGE_ADMIN_TOKEN=$(hex 32)|" \
  "$root/.env.selfhost.example" > "$out"

echo "Wrote $out for https://$domain"
echo
echo "Next:"
echo "  1. Point the DNS record of $domain at this server."
echo "  2. docker compose up -d"
echo
echo "Keep $out private: it holds the passwords of the database and the file store."
