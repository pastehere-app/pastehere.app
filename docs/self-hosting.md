# Self-hosting pastehere

- [Quick start](#quick-start)
- [Keeping files elsewhere](#keeping-files-elsewhere) (R2, B2, S3)
- [Updating](#updating)
- [Backups](#backups)
- [Behind your own reverse proxy](#behind-your-own-reverse-proxy)
- [Things to know](#things-to-know)
- [Troubleshooting](#troubleshooting)
- [Settings](#settings)

## Quick start

You need a server with Docker (Compose 2.24 or newer), ports 80 and 443 open,
and a domain name pointing at it. Browsers only allow the encryption APIs over
HTTPS, so the domain is not optional. x86-64 and ARM64 both work.

Everything else comes in the box: the app, its Postgres database,
[Garage](https://garagehq.deuxfleurs.fr) to store the files, and
[Caddy](https://caddyserver.com) to get the HTTPS certificate.

```sh
git clone https://github.com/pastehere-app/pastehere.app.git
cd pastehere.app
selfhost/configure.sh clip.example.com
docker compose up -d
```

`configure.sh` writes a `.env` file with your domain and freshly generated
passwords; nothing in it needs editing. Then open `https://clip.example.com`.
The first start takes a minute: the database schema is created, Garage is set
up, and Caddy obtains the certificate.

`docker compose ps` shows the app as `healthy` once it is ready. If something
keeps restarting, `docker compose logs <service>` says why; see
[Troubleshooting](#troubleshooting).

Files are kept in Garage, in the `garage-data` volume on the same server.
Browsers reach them at `https://<your domain>/pastehere-files/…`, through
Caddy, with URLs the app signs; nothing else can read or write them.

To build the image yourself instead of pulling it, add `build: .` to the `app`
service in `compose.yml` and start with `docker compose up -d --build`.
Building needs about 2 GB of memory.

To try it on your own computer first, use `pastehere.localhost` as the
domain: browsers send it to your machine, and Caddy gives it a local
certificate, so expect a certificate warning to click through.
`docker compose down -v` removes everything afterwards.

## Keeping files elsewhere

To store files in a bucket you already have (Cloudflare R2, Backblaze B2,
AWS S3 or any S3-compatible store) instead of the bundled Garage, add these to
`.env`, replacing the access key `configure.sh` generated:

```sh
COMPOSE_FILE=compose.yml:compose.external-s3.yml
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_REGION=auto
S3_ACCESS_KEY_ID=<key id>
S3_SECRET_ACCESS_KEY=<secret>
S3_BUCKET=<bucket name>
```

`S3_REGION` is `auto` for R2; other stores want their real region, for
example `us-east-1`. Garage is then not started.

The bucket's endpoint must be reachable from your users' browsers, since files
go directly between the browser and the bucket, and the bucket needs a CORS
rule for your site. Set this in your storage provider's dashboard:

```json
[
  {
    "AllowedOrigins": ["https://clip.example.com"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

Without it, text works and file uploads fail.

## Updating

```sh
git pull
docker compose pull
docker compose up -d
```

Schema changes are applied automatically on start. Changes are listed in
[CHANGELOG.md](../CHANGELOG.md) and on the
[releases page](https://github.com/pastehere-app/pastehere.app/releases);
anything that needs action from you is called out there.

By default you get the newest release. To stay on a version until you choose to
move, set it in `.env`:

```sh
PASTEHERE_VERSION=1.2.3   # or 1.2 for the newest 1.2.x
```

The `edge` tag is the current `main` branch, for trying changes before they are
released. Do not go back to an older version after a newer one has started:
schema changes are not undone. Restore a backup instead.

## Backups

Everything is in the Postgres database and the file store. Both hold only
ciphertext, but losing either loses the rooms. Run these from the directory
with `compose.yml`:

```sh
# the database, while it runs
docker compose exec -T db pg_dump -U pastehere -Fc pastehere > pastehere.dump

# the bundled file store: stopped for a moment so its copy is consistent
docker compose stop garage
docker run --rm --volumes-from "$(docker compose ps -aq garage)" -v "$PWD:/backup" \
  alpine tar czf /backup/garage.tar.gz /var/lib/garage
docker compose start garage
```

To restore onto a new server: clone the repository, run `configure.sh` (or
copy your old `.env`), then

```sh
docker compose up -d db garage
docker compose stop garage
docker run --rm --volumes-from "$(docker compose ps -aq garage)" -v "$PWD:/backup" \
  alpine sh -c "find /var/lib/garage/meta /var/lib/garage/data -mindepth 1 -delete && tar xzf /backup/garage.tar.gz -C /"
docker compose exec -T db pg_restore -U pastehere -d pastehere --clean --if-exists < pastehere.dump
docker compose up -d
```

With [an external bucket](#keeping-files-elsewhere), back it up with your
storage provider's tools instead. A database restored without its files shows
files that can no longer be downloaded.

`compose.yml` pins Postgres 17. Moving to a newer major version of Postgres
means dumping with the old version and restoring into the new one, as above;
changing the image tag alone will not start.

## Behind your own reverse proxy

If the server already runs nginx, Traefik or a tunnel on ports 80 and 443, add
this to `.env`:

```sh
COMPOSE_FILE=compose.yml:compose.behind-proxy.yml
```

and run `docker compose up -d`. The bundled Caddy then leaves HTTPS to your
proxy and serves plain HTTP on `127.0.0.1:3000` (change with `APP_PORT`); it
still routes requests between the app and the file store, so your proxy only
needs this one address. Your proxy must:

- serve the site over HTTPS, at `DOMAIN`,
- pass the `Host` header through unchanged, because file URLs are signed for
  it,
- set `X-Forwarded-For` to the visitor's address, because the rate limiter
  relies on it,
- accept request bodies as large as the largest file (15 MB by default),
- not buffer responses and not cut idle connections before 60 seconds: live
  updates are long-lived `text/event-stream` responses with a heartbeat every
  25 seconds.

For nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_read_timeout 120s;
    client_max_body_size 20m;
}
```

**Behind Cloudflare or another CDN**, the address your proxy sees is the
CDN's, so every visitor would share one rate limit. Set
`CLIENT_IP_HEADER=cf-connecting-ip` (or your CDN's equivalent), and make sure
the server only accepts connections from the CDN: anyone who can reach it
directly can put any address in that header.

## Things to know

- **One app container.** Live updates and rate limits are kept in the app's
  memory, so run a single instance of it. Do not put several replicas behind a
  load balancer.
- **Keep the app behind Caddy.** The rate limiter trusts the `X-Real-IP`
  header that Caddy sets. Do not publish the app's port 3000.
- **Anyone who can open the site can create rooms.** There are no accounts and
  no invitation step. Rooms are limited in size and creation is rate limited
  per address, but if the instance is only for you, restrict who can reach it
  (a VPN, an IP allowlist in your proxy, or your proxy's own authentication).
- **Limits.** A file can be up to 15 MB and a room up to 100 MB; change them
  with `MAX_FILE_MB` and `MAX_ROOM_MB`. A file is encrypted in the browser's
  memory, so very large files will fail on phones.
- **Rooms do not expire.** A room stays until one of its devices destroys it.
  A room whose every device was unpaired can never be opened again; the server
  removes those, with their files, within a few minutes.
- **HTTPS is remembered.** The app sends
  `Strict-Transport-Security: max-age=63072000; includeSubDomains`. Browsers
  that visited will insist on HTTPS for the instance's name and every name
  under it for two years, so give the instance a name of its own.
- **Monitoring.** `GET /api/health` answers 200 when the app can reach its
  database and 503 when it cannot.
- **What a self-hosted instance shows.** The home screen and rooms, nothing
  else, and it asks search engines not to index it.

## Troubleshooting

| What you see | Likely cause |
|---|---|
| Text works, files fail to upload | With the bundled store: `docker compose logs garage-init` and `docker compose logs garage`. Behind your own proxy: it changes the `Host` header, or refuses bodies over 1 MB (nginx's default). With an external bucket: it has no CORS rule for `https://<your domain>`, or `S3_ENDPOINT` is not reachable from the browser. The browser console shows the failed request. |
| Creating a room fails on a phone, works on `localhost` | The page is not served over HTTPS. Browsers only offer the encryption APIs on HTTPS and on `localhost`. |
| Items only appear after a reload | Something between the browser and the app is buffering or cutting the event stream. See "Behind your own reverse proxy". |
| "Rate limit" errors for everyone at once | The app sees one address for all visitors. See the note on CDNs above. |
| The app container restarts in a loop | It cannot reach or migrate the database. `docker compose logs app` has the reason; a `POSTGRES_PASSWORD` changed after the first start is the usual one, since the database keeps the password it was created with. |
| The app never starts; `garage-init` exited with an error | Its log says which step failed. `GARAGE_ADMIN_TOKEN` must be the same value Garage was started with; after changing `.env`, run `docker compose up -d` so both pick it up. |
| No certificate, browser shows a TLS error | `DOMAIN` does not resolve to this server yet, or ports 80 and 443 are not reachable. `docker compose logs caddy` shows the attempts. |

## Settings

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres 13 or newer. Set for you by `compose.yml`. |
| `SITE_URL` | Public URL of the instance. Set for you by `compose.yml`. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Access key for the file store. Generated by `configure.sh` for the bundled Garage. |
| `S3_BUCKET` | Bucket name. Default `pastehere-files`. |
| `S3_ENDPOINT`, `S3_REGION` | Where the file store is. Set for you by `compose.yml` for the bundled Garage; yours with `compose.external-s3.yml`. |
| `S3_PUBLIC_ENDPOINT` | Where browsers reach the file store, when that differs from `S3_ENDPOINT`. Set for you by `compose.yml` for the bundled Garage. |
| `GARAGE_RPC_SECRET`, `GARAGE_ADMIN_TOKEN` | Secrets of the bundled Garage. Generated by `configure.sh`. |
| `MAX_FILE_MB` | Largest file, in megabytes. Default 15, at most 500. |
| `MAX_ROOM_MB` | What one room may hold, in megabytes. Default 100. |
| `CLIENT_IP_HEADER` | Header the rate limiter reads the visitor's address from. Default `x-real-ip`. |
| `SOURCE_URL` | Only if you run modified code: where your users can get it. The room panel links to it. |
| `COMPOSE_FILE` | Read by Docker Compose: which compose files to apply, separated by `:`. |
| `PASTEHERE_VERSION` | Read by `compose.yml`, not the app: the image tag to run. Default `latest`. |
| `APP_PORT` | Read by `compose.behind-proxy.yml`: the loopback port your proxy forwards to. Default 3000. |
