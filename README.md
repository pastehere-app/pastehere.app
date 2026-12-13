# pastehere

[![CI](https://github.com/pastehere-app/pastehere.app/actions/workflows/image.yml/badge.svg?branch=main)](https://github.com/pastehere-app/pastehere.app/actions/workflows/image.yml)
[![Release](https://img.shields.io/github/v/release/pastehere-app/pastehere.app)](https://github.com/pastehere-app/pastehere.app/releases)
[![License: AGPL-3.0](https://img.shields.io/github/license/pastehere-app/pastehere.app)](LICENSE)

An end-to-end encrypted clipboard shared between your devices. Open a room on
one device, pair another by scanning a QR code or typing a 9-digit code, and
whatever you paste or drop in the room appears on all of them: text, links,
files.

- **Encrypted in the browser.** Text, files and file names are encrypted with
  AES-256-GCM before they leave the device. The server stores ciphertext and
  never has the key.
- **No accounts.** A room is a key shared by the devices you paired.
- **Runs in a browser.** Nothing to install; it can be added to a phone's home
  screen.
- **Seven languages.** English, French, Spanish, German, Portuguese, Japanese
  and Chinese.

A hosted version runs at [pastehere.app](https://pastehere.app). This
repository is the app itself, which you can run on your own server.

How the encryption and pairing work, and what they do not protect against, is
written up in [docs/crypto.md](docs/crypto.md). The implementation has not been
independently audited.

## Self-hosting

You need:

- a server with Docker and ports 80 and 443 open (x86-64 or ARM64),
- a domain name pointing at it (browsers only allow the encryption APIs over
  HTTPS),
- an S3-compatible bucket for files: Cloudflare R2, Backblaze B2, AWS S3, or
  your own MinIO or Garage. The bucket's endpoint must be reachable from your
  users' browsers, because files go directly between the browser and the
  bucket.

### 1. Configure

Clone the repository and create a `.env` file next to `compose.yml`:

```sh
cp .env.selfhost.example .env
```

Then fill it in:

```sh
DOMAIN=clip.example.com
POSTGRES_PASSWORD=<long random string of letters and digits>

S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_REGION=auto
S3_ACCESS_KEY_ID=<key id>
S3_SECRET_ACCESS_KEY=<secret>
S3_BUCKET=<bucket name>
```

`openssl rand -hex 24` makes a suitable database password. Use only letters
and digits: the password becomes part of a connection URL.

`S3_REGION` is `auto` for R2; other stores want their real region (for example
`us-east-1`, or `garage` for Garage).

### 2. Allow your domain on the bucket

Browsers upload and download through presigned URLs, so the bucket needs a
CORS rule for your site. Set this in your storage provider's dashboard:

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

### 3. Start

```sh
docker compose up -d
```

This pulls the app image (`ghcr.io/pastehere-app/pastehere.app`), starts
Postgres, and starts Caddy, which obtains an HTTPS certificate for your domain.
The database schema is created on first start. Open `https://<your domain>`.

`docker compose ps` shows the app as `healthy` once it has reached the
database. If it keeps restarting, `docker compose logs app` says why.

To build the image yourself instead, replace the `image:` line of the `app`
service in `compose.yml` with `build: .` and run `docker compose up -d --build`.
Building needs about 2 GB of memory.

### Updating

```sh
git pull
docker compose pull
docker compose up -d
```

Schema changes are applied automatically on start. Changes are listed in
[CHANGELOG.md](CHANGELOG.md) and on the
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

### Backups

Everything is in two places: the Postgres volume and your bucket. Both hold
only ciphertext, but losing either loses the rooms.

```sh
# back up
docker compose exec -T db pg_dump -U pastehere -Fc pastehere > pastehere.dump

# restore, into an instance whose app is stopped
docker compose stop app
docker compose exec -T db pg_restore -U pastehere -d pastehere --clean --if-exists < pastehere.dump
docker compose start app
```

Back up the bucket with your storage provider's tools. A database restored
without its bucket shows files that can no longer be downloaded.

`compose.yml` pins Postgres 17. Moving to a newer major version of Postgres
means dumping with the old version and restoring into the new one, as above;
changing the image tag alone will not start.

### Behind your own reverse proxy

If the server already runs nginx, Traefik or a tunnel, leave out the bundled
Caddy:

```sh
docker compose -f compose.yml -f compose.behind-proxy.yml up -d
```

The app then listens on `127.0.0.1:3000` (change with `APP_PORT`). `DOMAIN` is
still needed: it is the public name the app puts in its links. Your proxy must:

- serve the site over HTTPS,
- set `X-Real-IP` to the visitor's address, overwriting whatever the client
  sent, because the rate limiter trusts it,
- not buffer responses and not cut idle connections before 60 seconds: live
  updates are long-lived `text/event-stream` responses with a heartbeat every
  25 seconds.

For nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 120s;
}
```

**Behind Cloudflare or another CDN**, the address your proxy sees is the
CDN's, so every visitor would share one rate limit. Set
`CLIENT_IP_HEADER=cf-connecting-ip` (or your CDN's equivalent), and make sure
the server only accepts connections from the CDN: anyone who can reach it
directly can put any address in that header.

### Things to know

- **One app container.** Live updates and rate limits are kept in the app's
  memory, so run a single instance of it. Do not put several replicas behind a
  load balancer.
- **Keep the app behind the proxy.** The rate limiter trusts the `X-Real-IP`
  header that Caddy sets. Do not expose port 3000 directly.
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

### Troubleshooting

| What you see | Likely cause |
|---|---|
| Text works, files fail to upload | The bucket has no CORS rule for `https://<your domain>`, or `S3_ENDPOINT` is not reachable from the browser. The browser console shows the blocked request. |
| Creating a room fails on a phone, works on `localhost` | The page is not served over HTTPS. Browsers only offer the encryption APIs on HTTPS and on `localhost`. |
| Items only appear after a reload | Something between the browser and the app is buffering or cutting the event stream. See "Behind your own reverse proxy". |
| "Rate limit" errors for everyone at once | The app sees one address for all visitors. See the note on CDNs above. |
| The app container restarts in a loop | It cannot reach or migrate the database. `docker compose logs app` has the reason; a `POSTGRES_PASSWORD` changed after the first start is the usual one, since the database keeps the password it was created with. |
| No certificate, browser shows a TLS error | `DOMAIN` does not resolve to this server yet, or ports 80 and 443 are not reachable. `docker compose logs caddy` shows the attempts. |

### Settings

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres 13 or newer. Set for you by `compose.yml`. |
| `SITE_URL` | Public URL of the instance. Set for you by `compose.yml`. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` | The file store. |
| `MAX_FILE_MB` | Largest file, in megabytes. Default 15, at most 500. |
| `MAX_ROOM_MB` | What one room may hold, in megabytes. Default 100. |
| `CLIENT_IP_HEADER` | Header the rate limiter reads the visitor's address from. Default `x-real-ip`. |
| `SOURCE_URL` | Only if you run modified code: where your users can get it. The room panel links to it. |
| `PASTEHERE_VERSION` | Read by `compose.yml`, not the app: the image tag to run. Default `latest`. |
| `APP_PORT` | Read by `compose.behind-proxy.yml`: the loopback port the app is published on. Default 3000. |

## Development

Requires [Bun](https://bun.sh) and a Postgres database.

```sh
bun install
cp .env.example .env.local   # fill in DATABASE_URL and the S3_* values
bun run dev
```

Then open `http://localhost:3000`. For files to work locally, add
`http://localhost:3000` to the bucket's CORS rule.

```sh
bun run typecheck
bun test
```

`scripts/e2e/run.sh` builds the production image and runs the end-to-end
checks against it, next to a throwaway Postgres and MinIO. It needs Docker and
is what CI runs. The two suites in `scripts/e2e/` can also be pointed at a
server you started yourself; each file says how.

To test on a phone you need HTTPS and a tunnel that passes server-sent events
through. Cloudflare quick tunnels (`trycloudflare.com`) do not, so live updates
will not arrive through one; a named tunnel on your own hostname works. Add the
hostname to `DEV_ALLOWED_ORIGINS` in `.env.local`.

### Layout

| Path | What is there |
|---|---|
| `app/` | Pages and API routes (Next.js App Router) |
| `components/` | UI |
| `lib/crypto/` | Encryption, key storage, the CPace pairing handshake |
| `lib/db/` | Postgres client and migrations |
| `lib/events.ts`, `lib/sse.ts` | Live updates over server-sent events |
| `instance/` | Hooks for adding navigation, a footer or analytics to a deployment; empty by default |
| `messages/` | Translations |

## Contributing

Bug reports and ideas are welcome as issues. Code contributions are not
accepted for now; see [CONTRIBUTING.md](CONTRIBUTING.md). For help running
your own instance, see [SUPPORT.md](SUPPORT.md). Everyone taking part is
expected to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Security

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Slah LAYOUNI

[AGPL-3.0](LICENSE). You can use, modify and host it. If you run a modified
version for other people, you must make your modified source available to them;
set `SOURCE_URL` so the app links to it.
